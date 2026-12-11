import { AppError } from '../lib/errors.js';

// Eventos que confirman el cobro. `completed` sólo cuenta si el pago ya está
// `paid`: con métodos asincrónicos llega primero en `unpaid` y confirma después
// `async_payment_succeeded`.
const PAID_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded'
]);

// Eventos que cierran el intento sin cobrar: el pedido pasa a `Cancelado` y se
// libera cualquier reserva existente. Si el cliente ya canceló desde el navegador,
// el pago queda `cancelada` y no se vuelve a liberar.
const FAILED_EVENTS = {
  'checkout.session.async_payment_failed': 'fallida',
  'checkout.session.expired': 'expirada'
};

/**
 * Procesa eventos de Stripe de forma idempotente: la transición a `pagada` del
 * repositorio devuelve `transitioned: true` sólo la primera vez, y el CRM se
 * sincroniza una única vez en ese caso. La reserva de Inventario se crea tras
 * confirmar el pago, tanto con tarjeta como con transferencia manual.
 */
export function createStripeWebhookService({ paymentRepository, orders, crm, finanzas, inventoryMovement }) {
  /**
   * Sincronización CRM best-effort del pedido ya pagado. Reutiliza la clave
   * idempotente del pedido para que el CRM pueda descartar duplicados.
   */
  async function syncCrm(idPedido, idCliente) {
    if (!Number.isSafeInteger(idCliente) || idCliente <= 0) {
      return 'skipped';
    }
    const stored = await orders.get(idCliente, idPedido);
    const event = stored?.event;
    if (!event?.key) {
      return 'skipped';
    }
    if (event.status === 'synced') {
      return 'synced';
    }
    const payload = { ...(event.payload ?? {}), id_pedido: idPedido };
    const status = await crm.send(payload, `lesgo-order-${idCliente}-${event.key}`);
    await orders.markCrm(idPedido, status);
    return status;
  }

  /**
   * Libera la reserva en Inventario cuando el intento de pago se cierra sin
   * cobrar (expiración o fallo definitivo). Si la liberación falla se propaga el
   * error para que el route handler responda 500 y Stripe reintente: Inventario
   * no expira las reservas por tiempo.
   */
  async function releaseReservation(idPedido) {
    if (!inventoryMovement || inventoryMovement.mode === 'disabled') {
      return { status: 'disabled' };
    }
    if (!Number.isSafeInteger(Number(idPedido)) || Number(idPedido) <= 0) {
      return { status: 'skipped' };
    }
    return inventoryMovement.release(idPedido);
  }

  /**
   * Devuelve la fila local del pago. Si el webhook llegó antes de que el backend
   * guardara la sesión, se crea desde la metadata (por eso se copia `monto` allí).
   */
  async function ensurePago(session, sessionId) {
    const existing = await paymentRepository.findBySession(sessionId);
    if (existing) {
      return existing;
    }
    const idPedido = Number(session?.metadata?.id_pedido);
    const monto = Number(session?.metadata?.monto);
    if (!Number.isSafeInteger(idPedido) || idPedido <= 0 || !Number.isFinite(monto) || monto <= 0) {
      // 500 para que Stripe reintente: sin estos datos no hay forma de conciliar.
      throw new AppError(
        500,
        'PAYMENT_METADATA_MISSING',
        'El evento de Stripe no trae los datos del pedido.'
      );
    }
    return paymentRepository.insertFromWebhook({ idPedido, sessionId, monto });
  }

  async function reserveConfirmedOrder(idPedido, idCliente) {
    if (!inventoryMovement || inventoryMovement.mode === 'disabled') {
      return { status: 'disabled' };
    }
    if (!Number.isSafeInteger(idPedido) || idPedido <= 0 || !Number.isSafeInteger(idCliente) || idCliente <= 0) {
      throw new AppError(500, 'PAYMENT_ORDER_METADATA_INVALID', 'No se pudo identificar el pedido pagado para reservar stock.');
    }

    const stored = await orders.get(idCliente, idPedido);
    if (!stored?.pedido) {
      throw new AppError(500, 'PAID_ORDER_NOT_FOUND', 'No se encontró el pedido pagado para reservar stock.');
    }
    if (stored.pedido.estado !== 'Pagada') {
      throw new AppError(409, 'ORDER_NOT_PAID', 'No se puede reservar stock antes de confirmar el pago.');
    }
    if (!['tarjeta', 'transferencia'].includes(stored.pedido.metodo_pago)) {
      return { status: 'skipped' };
    }

    const lineas = (stored.detalle?.length ? stored.detalle : (stored.event?.payload?.items ?? []))
      .map(linea => ({
        id_producto: linea.id_producto,
        cantidad: Number(linea.cantidad)
      }));
    if (!lineas.length) {
      throw new AppError(500, 'ORDER_LINES_MISSING', 'No se pudieron recuperar los productos para reservar el pedido pagado.');
    }

    try {
      return await inventoryMovement.reserve({ idPedido, lineas });
    } catch (error) {
      console.error(`[pagos] No se pudo reservar el stock del pedido pagado ${idPedido}: ${error.message}`);
      throw new AppError(
        500,
        'INVENTORY_RESERVATION_FAILED',
        'El pago se confirmó, pero no se pudo reservar el stock. Stripe reintentará la notificación.',
        { inventoryCode: error.code ?? null, lineas: error.details?.lineas ?? null }
      );
    }
  }

  async function handleEvent(event) {
    const type = event?.type;
    const session = event?.data?.object;
    const sessionId = typeof session?.id === 'string' && session.id ? session.id : null;

    if (!sessionId || (!PAID_EVENTS.has(type) && !FAILED_EVENTS[type])) {
      return { received: true, ignored: true, crmSync: null, finanzasSync: null, inventorySync: null };
    }

    const pago = await ensurePago(session, sessionId);

    if (FAILED_EVENTS[type]) {
      const result = await paymentRepository.markFailed({
        sessionId,
        estado: FAILED_EVENTS[type]
      });
      const pagoCerrado = result.pago;
      // No se libera una venta ya confirmada, un pago en revisión ni un pago
      // que el cliente ya canceló desde el navegador.
      if (pagoCerrado && !['pagada', 'revision', 'cancelada'].includes(pagoCerrado.estado)) {
        // Salvaguarda: si hay un intento más nuevo abierto, este evento es viejo.
        const abierto = await paymentRepository.findOpenByOrder(pagoCerrado.id_pedido);
        if (!abierto || abierto.stripe_session_id === sessionId) {
          try {
            // Si la liberación falla se propaga como 500 para que Stripe reintente.
            await releaseReservation(pagoCerrado.id_pedido);
          } catch (error) {
            throw new AppError(500, error?.code ?? 'INVENTORY_RELEASE_FAILED', error?.message ?? 'No se pudo liberar la reserva.');
          }
          // Cierra el pedido pendiente si el cliente no volvió por cancel_url.
          if (orders.mode && typeof orders.markCancelled === 'function') {
            await orders.markCancelled(pagoCerrado.id_pedido);
          }
        }
      }
      return { received: true, estado: pagoCerrado?.estado ?? null, crmSync: null, finanzasSync: null, inventorySync: null };
    }

    if (type === 'checkout.session.completed' && session.payment_status !== 'paid') {
      // Pago asincrónico aún en curso: se espera a async_payment_succeeded.
      return { received: true, pending: true, crmSync: null, finanzasSync: null, inventorySync: null };
    }

    // CLP es de cero decimales, así que `amount_total` llega en la misma escala
    // que `ecom_pago.monto` (pesos) y la conciliación es una comparación directa.
    const amountTotal = session.amount_total === undefined || session.amount_total === null
      ? null
      : Number(session.amount_total);

    const result = await paymentRepository.markPaid({ sessionId, amountTotal });
    const transitioned = result.transitioned === true;
    if (!transitioned && result.pago?.estado !== 'pagada') {
      return {
        received: true,
        transitioned: false,
        reason: result.reason,
        crmSync: null,
        finanzasSync: null,
        inventorySync: null
      };
    }

    const idPedido = Number(pago.id_pedido);
    const idCliente = Number(pago.id_cliente ?? session.metadata?.id_cliente);

    if (orders.mode === 'mock') {
      const orderUpdated = await orders.markPaid(idPedido);
      if (!orderUpdated) {
        throw new AppError(
          500,
          'ORDER_STATE_SYNC_FAILED',
          'No se pudo actualizar el estado del pedido después de confirmar el pago.'
        );
      }
    }

    // CRM y Finanzas siguen siendo best-effort; la reserva se espera para que
    // cualquier fallo quede visible y Stripe reintente el webhook.
    const crmSync = transitioned
      ? syncCrm(idPedido, idCliente).catch((error) => {
          console.error(`[pagos] CRM no sincronizado para el pedido ${idPedido}: ${error.message}`);
          return 'pending';
        })
      : null;

    const montoTotal = Number(result.pago?.monto);
    const puedeEnviar = transitioned && finanzas?.mode === 'http'
      && Number.isSafeInteger(idPedido) && idPedido > 0
      && Number.isSafeInteger(idCliente) && idCliente > 0
      && Number.isSafeInteger(montoTotal) && montoTotal > 0
      && pago.id_pago !== undefined && pago.id_pago !== null;
    const finanzasSync = puedeEnviar
      ? finanzas.enviarCobroConfirmado({
          // En esta versión `id_venta = id_pedido` (relación 1:1).
          id_venta: idPedido,
          id_pedido: idPedido,
          id_cliente: idCliente,
          id_pago: String(pago.id_pago),
          monto_total: montoTotal,
          metodo_pago: 'tarjeta',
          estado_pago: 'pagada',
          fecha_confirmacion: result.pago.pagado_en ?? new Date().toISOString(),
          referencia_transaccion: String(session.payment_intent ?? session.id ?? sessionId).slice(0, 100)
        }).catch((error) => {
          console.error(`[finanzas] cobro.confirmado no enviado para el pago ${pago.id_pago}: ${error.message}`);
          return 'pending';
        })
      : null;

    // La reserva es idempotente por pedido y se reintenta ante webhooks repetidos.
    const inventorySync = await reserveConfirmedOrder(idPedido, idCliente);
    return { received: true, transitioned, crmSync, finanzasSync, inventorySync };
  }

  async function handleConfirmedSession({ sessionId, amountTotal, idPedido, idCliente }) {
    return handleEvent({
      type: 'checkout.session.completed',
      data: {
          object: {
            id: sessionId,
            payment_status: 'paid',
            amount_total: amountTotal,
            metadata: {
              id_pedido: String(idPedido),
              id_cliente: String(idCliente)
            }
          }
      }
    });
  }

  return { handleEvent, handleConfirmedSession, reserveConfirmedOrder };
}