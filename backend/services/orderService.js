import { createHash } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import { emitirCobroConfirmadoTransferencia } from './finanzasCobros.js';
import { enriquecerStock, stockUnavailable } from '../lib/stockErrors.js';
import {
  isValidRut,
  normalizeRut,
  formatRut,
  isValidPhoneCl,
  normalizePhoneCl,
  isValidComuna,
  validateAddress,
  validateCity
} from '../utils/chileanValidation.js';

const invalid = (message) => new AppError(400, 'INVALID_ORDER', message);
const invalidRut = (message) => new AppError(400, 'INVALID_RUT', message);
const invalidPhone = (message) => new AppError(400, 'INVALID_PHONE', message);
const invalidComuna = (message) => new AppError(400, 'INVALID_COMUNA', message);
// En modo postgres el id de producto es el entero de inventario.inv_producto.
const numericIdPattern = /^\d+$/;
const shippingFields = [
  'direccion_entrega',
  'comuna_entrega',
  'ciudad_entrega',
  'telefono_contacto'
];
const MAX_QUANTITY_PER_LINE = 99;

// Estados internos de la BD → estados que entiende el frontend (y sus PASOS de
// seguimiento). Los pedidos mock ya vienen con el estado visual en minúsculas,
// por eso el fallback devuelve el valor original.
const ESTADO_DOMINIO_A_VISUAL = {
  Pendiente: 'recibida',
  Pagada: 'pagada',
  Enviada: 'enviada',
  Entregada: 'entregada',
  Cancelado: 'cancelada'
};

export const visualOrder = (pedido) => ({
  ...pedido,
  estado_dominio: pedido.estado,
  estado: ESTADO_DOMINIO_A_VISUAL[pedido.estado] ?? pedido.estado
});

function validateRequest(body, customer, key) {
  if (!key || !/^[a-zA-Z0-9_-]{8,128}$/.test(key)) {
    throw invalid('Envía Idempotency-Key (8 a 128 caracteres).');
  }
  if (!body || !Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
    throw invalid('El pedido requiere entre 1 y 100 productos.');
  }
  if (body.id_cliente !== undefined && body.id_cliente !== customer.id_cliente) {
    throw new AppError(403, 'CUSTOMER_MISMATCH', 'El cliente no coincide con la sesión.');
  }

  const order = { id_cliente: customer.id_cliente, estado: 'Pendiente' };
  for (const name of shippingFields) {
    const value = body.envio?.[name];
    if (typeof value !== 'string' || !value.trim() || value.length > 250) {
      throw invalid(`Campo de envío requerido o inválido: ${name}.`);
    }
    order[name] = value.trim();
  }

  // Validaciones específicas por campo.
  const addressError = validateAddress(order.direccion_entrega);
  if (addressError) throw invalid(addressError);
  const cityError = validateCity(order.ciudad_entrega);
  if (cityError) throw invalid(cityError);
  if (!isValidComuna(order.comuna_entrega)) {
    throw invalidComuna('La comuna no es válida.');
  }
  const normalizedPhone = normalizePhoneCl(order.telefono_contacto);
  if (!normalizedPhone) {
    throw invalidPhone('Ingresa un teléfono chileno de 9 dígitos (ej. +56 9 1234 5678).');
  }
  order.telefono_contacto = normalizedPhone;

  // RUT de facturación: editable en checkout; si no viene, se usa el de la cuenta.
  const rawRut = body.envio?.rut ?? customer.rut;
  if (!isValidRut(rawRut)) {
    throw invalidRut('El RUT no es válido. Revisa el dígito verificador.');
  }
  const rutContacto = formatRut(rawRut);

  if (!['tarjeta', 'transferencia'].includes(body.metodo_pago)) {
    throw invalid('Método de pago no admitido.');
  }
  if (body.observaciones !== undefined &&
      (typeof body.observaciones !== 'string' || body.observaciones.length > 1000)) {
    throw invalid('Observaciones inválidas.');
  }
  order.metodo_pago = body.metodo_pago;
  order.observaciones = (body.observaciones || '').trim();

  const quantities = new Map();
  for (const item of body.items) {
    if (typeof item?.id_producto !== 'string' || !item.id_producto.trim() ||
        !Number.isSafeInteger(item.cantidad) || item.cantidad <= 0 || item.cantidad > MAX_QUANTITY_PER_LINE) {
      throw invalid('Producto o cantidad inválidos.');
    }
    const previousQuantity = quantities.get(item.id_producto) || 0;
    quantities.set(item.id_producto, previousQuantity + item.cantidad);
  }

  const items = [...quantities].sort(([first], [second]) => first.localeCompare(second));
  return { order, items, rutContacto };
}

async function resolveLines(items, inventory, persistenceMode) {
  const lines = [];
  const snapshots = [];
  const canonicalIds = new Set();
  let totalCents = 0;

  for (const [id, quantity] of items) {
    const product = await inventory.get(id);
    if (persistenceMode === 'postgres' && !numericIdPattern.test(product.id)) {
      throw invalid('PostgreSQL requiere el id numérico real de Inventario; no se convierten slugs.');
    }
    if (canonicalIds.has(product.id)) {
      throw invalid('Producto duplicado mediante identificadores alternativos.');
    }
    canonicalIds.add(product.id);

    if (quantity > product.stock) {
      throw stockUnavailable(
        [{ id_producto: product.id, solicitado: quantity, reservado: 0, disponible: product.stock }],
        new Map([[String(product.id), product.name]])
      );
    }
    const unitPriceCents = Math.round(product.price * 100);
    if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents < 0) {
      throw new AppError(502, 'INVALID_PRICE', 'Precio de Inventario inválido.');
    }
    totalCents += unitPriceCents * quantity;
    if (!Number.isSafeInteger(totalCents)) {
      throw invalid('Total de pedido fuera de rango.');
    }

    lines.push({
      id_producto: product.id,
      cantidad: quantity,
      precio_unitario: unitPriceCents / 100
    });
    snapshots.push({
      id_producto: product.id,
      nombre: product.name,
      codigo: product.code,
      imagen: product.image
    });
  }
  return { lines, snapshots, total: totalCents / 100 };
}

export async function createOrder({
  body, customer, key, inventory, inventoryMovement, orders, crm, finanzas, deferCrm = false
}) {
  const { order, items, rutContacto } = validateRequest(body, customer, key);
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ order, items }))
    .digest('hex');

  let result = await orders.findByKey(customer.id_cliente, key);
  if (result) {
    result = { ...result, replay: true };
  } else {
    const { lines, snapshots, total } = await resolveLines(items, inventory, orders.mode);
    order.monto_total = total;
    const payload = {
      version: 1,
      cliente: {
        id_cliente: customer.id_cliente,
        nombre: customer.nombre,
        email: customer.email,
        rut: customer.rut
      },
      rut_contacto: rutContacto,
      envio: Object.fromEntries(shippingFields.map(name => [name, order[name]])),
      metodo_pago: order.metodo_pago,
      monto_total: order.monto_total,
      estado: 'Pendiente',
      items: lines,
      productos: snapshots
    };
    result = await orders.create(order, lines, { key, fingerprint, payload });
  }

  const nombres = new Map(
    (result.event?.payload?.productos ?? snapshots ?? [])
      .map((p) => [String(p.id_producto), p.nombre])
  );

  try {
    await inventoryMovement.reserve({
      idPedido: result.pedido.id_pedido,
      lineas: result.detalle.map((l) => ({ id_producto: l.id_producto, cantidad: l.cantidad }))
    });
  } catch (error) {
    // Solo se descarta una creación nueva. En un replay el pedido puede tener
    // pagos o historia que no deben borrarse.
    const descartable = ['STOCK_UNAVAILABLE', 'PRODUCT_NOT_FOUND'].includes(error.code);
    if (descartable && !result.replay) {
      await orders.discard(result.pedido.id_pedido);
    }
    if (error.code === 'STOCK_UNAVAILABLE') {
      throw await enriquecerStock(error, result.detalle, nombres, inventory);
    }
    // 503 (Inventario caído) y 409 de pedido liberado: el pedido se conserva.
    throw error;
  }

  if (result.event.fingerprint !== fingerprint) {
    throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya corresponde a otra solicitud.');
  }

  // Transferencia: por simpleza, el pedido se marca `Pagada` directamente en el
  // alta (sin esperar la confirmación externa). Se confirma sólo en creación
  // nueva: en un replay el estado ya está persistido. Un fallo de esta
  // confirmación no debe romper la compra; el endpoint manual queda como red de
  // seguridad.
  if (!result.replay &&
      String(result.pedido?.metodo_pago ?? '').trim().toLowerCase() === 'transferencia') {
    try {
      const confirmacion = await orders.confirmTransfer(result.pedido.id_pedido, {
        fecha: new Date().toISOString()
      });
      if (confirmacion?.resultado === 'confirmado' || confirmacion?.resultado === 'ya_confirmado') {
        const pagadoEn = confirmacion.pagadoEn ?? new Date().toISOString();
        result = {
          ...result,
          pedido: { ...result.pedido, estado: 'Pagada', pagado_en: pagadoEn }
        };
        await emitirCobroConfirmadoTransferencia({
          finanzas,
          idVenta: result.pedido.id_pedido,
          pedido: result.pedido,
          pagadoEn,
          referencia: `transfer-${result.pedido.id_pedido}`
        });
      }
    } catch (error) {
      console.error(
        `[pedidos] No se pudo confirmar automáticamente el pedido ${result.pedido.id_pedido}: ${error.message}`
      );
    }
  }

  let crmStatus = result.event.status;
  // Con `deferCrm` el pedido se queda con CRM `pending` hasta que el webhook de
  // pago lo confirme; así no se registra en el CRM un pedido nunca pagado.
  if (!deferCrm && crmStatus !== 'synced') {
    try {
      const crmPayload = { ...result.event.payload, id_pedido: result.pedido.id_pedido };
      const crmKey = `lesgo-order-${customer.id_cliente}-${key}`;
      crmStatus = await crm.send(crmPayload, crmKey);
      await orders.markCrm(result.pedido.id_pedido, crmStatus);
    } catch {
      crmStatus = 'pending';
    }
  }
  return { ...result, crmStatus };
}
