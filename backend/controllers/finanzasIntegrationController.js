// backend/controllers/finanzasIntegrationController.js
//
// Endpoints que Ventas expone para Finanzas. Finanzas llama este GET de forma
// síncrona (PuenteHttp) antes de registrar un cobro: espera `200` con
// `{ id (string), habilitada (boolean), ... }` y mapea `404` a VENTA_INEXISTENTE.
import { AppError } from '../lib/errors.js';

const parsearIdVenta = (valor) => {
  if (!/^[1-9]\d*$/.test(String(valor))) {
    throw new AppError(400, 'INVALID_SALE_ID', 'El ID de venta debe ser un entero positivo.');
  }
  const id = Number(valor);
  if (!Number.isSafeInteger(id)) {
    throw new AppError(400, 'INVALID_SALE_ID', 'El ID de venta debe ser un entero positivo.');
  }
  return id;
};

// Acepta cualquier fecha ISO-8601 parseable; se normaliza a UTC para que el
// evento no dependa de la zona horaria del emisor.
const parsearFecha = (valor) => {
  if (valor === undefined || valor === null || valor === '') {
    return null;
  }
  const fecha = new Date(String(valor));
  if (Number.isNaN(fecha.getTime())) {
    throw new AppError(400, 'INVALID_CONFIRMATION_DATE', 'La fecha de confirmación debe ser ISO-8601.');
  }
  return fecha.toISOString();
};

/**
 * GET /api/integracion/ventas/:id_venta
 *
 * En esta versión `id_venta = id_pedido` (decisión 1 del plan). El pedido se
 * lee del mismo lector que usa la integración con Logística: devuelve los
 * productos y el estado en minúsculas (`pagada`, `pendiente`, ...).
 */
export const getVentaValidacion = async (req, res) => {
  try {
    const idVenta = parsearIdVenta(req.params.id_venta);
    const pedido = await req.app.locals.logisticaOrders.getById(idVenta);

    if (!pedido || !Number.isSafeInteger(Number(pedido.id_pedido)) || Number(pedido.id_pedido) <= 0) {
      // 404 -> Finanzas lo mapea a VENTA_INEXISTENTE.
      throw new AppError(404, 'VENTA_INEXISTENTE', `No encontramos la venta ${idVenta}.`);
    }

    const estado = String(pedido.estado ?? '').toLowerCase();
    // Finanzas exige strings y `habilitada` booleana; `id` debe ser el mismo
    // valor solicitado (comparado como string).
    return res.json({
      id: String(idVenta),
      habilitada: estado === 'pagada',
      id_pedido: String(pedido.id_pedido),
      id_cliente: String(pedido.cliente?.id_cliente ?? ''),
      monto_total: String(pedido.monto_total)
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    console.error(`[integracion-finanzas] Fallo validando la venta: ${error.message}`);
    throw new AppError(503, 'SALES_UNAVAILABLE', 'No se pudo validar la venta en este momento.');
  }
};

/**
 * POST /api/integracion/ventas/:id_venta/confirmar-pago
 *
 * Confirma manualmente un pago por transferencia: transiciona el pedido a
 * `Pagada`, registra `pagado_en` (visible para Logística) y publica
 * `cobro.confirmado` con `metodo_pago: 'transferencia'`. Es idempotente: repetir
 * la llamada reemite el evento (Finanzas deduplica por `id_pago`) sin volver a
 * transicionar el pedido.
 *
 * Body opcional:
 *   { "fecha_confirmacion": "<ISO-8601>", "referencia_transaccion": "<≤100>" }
 */
export const confirmarPagoTransferencia = async (req, res) => {
  try {
    const idVenta = parsearIdVenta(req.params.id_venta);
    const body = req.body ?? {};
    const fechaSolicitada = parsearFecha(body.fecha_confirmacion);
    const referencia = String(body.referencia_transaccion ?? '').trim().slice(0, 100)
      || `transfer-${idVenta}`;

    const orders = req.app.locals.orders;
    if (!orders || typeof orders.confirmTransfer !== 'function') {
      throw new AppError(
        503,
        'SALES_UNAVAILABLE',
        'La confirmación de pagos no está disponible en este entorno.'
      );
    }

    const resultado = await orders.confirmTransfer(idVenta, {
      fecha: fechaSolicitada ?? new Date().toISOString()
    });

    if (resultado?.resultado === 'not_found') {
      throw new AppError(404, 'VENTA_INEXISTENTE', `No encontramos la venta ${idVenta}.`);
    }
    if (resultado?.resultado === 'metodo_no_soportado') {
      throw new AppError(
        409,
        'PAYMENT_METHOD_NOT_SUPPORTED',
        'El pedido no fue creado con pago por transferencia.'
      );
    }
    if (resultado?.resultado === 'estado_no_pagable') {
      throw new AppError(409, 'ORDER_NOT_PAYABLE', 'El pedido no está pendiente de pago.');
    }

    const yaConfirmado = resultado.resultado === 'ya_confirmado';
    const pedido = resultado.pedido ?? {};
    // En una repetición se conserva el `pagado_en` almacenado para que el evento
    // sea estable; si no existe (conciliación manual), se cae a la fecha actual.
    const pagadoEn = resultado.pagadoEn ?? fechaSolicitada ?? new Date().toISOString();
    const idPago = `transfer-${idVenta}`;

    const datos = {
      id_venta: idVenta,
      id_pedido: idVenta,
      id_cliente: Number(pedido.id_cliente),
      id_pago: idPago,
      monto_total: Number(pedido.monto_total),
      metodo_pago: 'transferencia',
      estado_pago: 'pagada',
      fecha_confirmacion: pagadoEn,
      referencia_transaccion: referencia
    };

    const paymentWebhooks = req.app.locals.paymentWebhooks;
    if (!paymentWebhooks || typeof paymentWebhooks.reserveConfirmedOrder !== 'function') {
      throw new AppError(503, 'INVENTORY_UNAVAILABLE', 'No está disponible la reserva de stock.');
    }
    await paymentWebhooks.reserveConfirmedOrder(idVenta, Number(pedido.id_cliente));

    // El pago ya está confirmado en Ventas: un fallo de Finanzas no debe
    // revertirlo ni responder error (el dinero ya llegó). Se informa `evento`.
    const finanzas = req.app.locals.finanzas;
    let evento;
    if (!finanzas || finanzas.mode === 'disabled') {
      evento = 'skipped';
    } else {
      try {
        const entrega = await finanzas.enviarCobroConfirmado(datos);
        evento = { status: entrega?.status ?? null, ok: Boolean(entrega?.ok) };
      } catch (error) {
        console.error(
          `[integracion-finanzas] cobro.confirmado no enviado para la venta ${idVenta}: ${error.message}`
        );
        evento = 'pending';
      }
    }

    return res.json({
      success: true,
      id_venta: String(idVenta),
      id_pedido: String(idVenta),
      ya_confirmado: yaConfirmado,
      pagado_en: pagadoEn,
      id_pago: idPago,
      evento
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    console.error(`[integracion-finanzas] Fallo confirmando el pago de la venta: ${error.message}`);
    throw new AppError(503, 'SALES_UNAVAILABLE', 'No se pudo confirmar el pago en este momento.');
  }
};
