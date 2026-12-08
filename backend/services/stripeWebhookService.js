import { AppError } from '../lib/errors.js';

// Eventos que confirman el cobro. `completed` sólo cuenta si el pago ya está
// `paid`: con métodos asincrónicos llega primero en `unpaid` y confirma después
// `async_payment_succeeded`.
const PAID_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded'
]);

// Eventos que cierran el intento sin cobrar. El pedido sigue `Pendiente`.
const FAILED_EVENTS = {
  'checkout.session.async_payment_failed': 'fallida',
  'checkout.session.expired': 'expirada'
};

/**
 * Procesa eventos de Stripe de forma idempotente: la transición a `pagada` del
 * repositorio devuelve `transitioned: true` sólo la primera vez, y tanto el CRM
 * como el descuento de inventario se disparan únicamente en ese caso.
 */
export function createStripeWebhookService({ paymentRepository, orders, crm, inventoryMovement }) {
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
   * Notificación best-effort de egreso (SALIDA) hacia Inventario al confirmar
   * el pago. Lee las líneas desde `orders.get` (o el outbox si no hay detalle).
   */
  async function syncInventoryEgress(idPedido, idCliente) {
    if (!inventoryMovement || inventoryMovement.mode === 'disabled') {
      return { status: 'disabled' };
    }
    if (!Number.isSafeInteger(idCliente) || idCliente <= 0) {
      return { status: 'skipped' };
    }
    const stored = await orders.get(idCliente, idPedido);
    const lineas = stored?.detalle?.length
      ? stored.detalle
      : (stored?.event?.payload?.items ?? []);

    if (!lineas.length) {
      return { status: 'skipped' };
    }
    return inventoryMovement.registerEgress({ idPedido, lineas });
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

  return {
    /**
     * @returns {{ received: true, ignored?: true, pending?: boolean, transitioned?: boolean,
     *             estado?: string|null, reason?: string, crmSync: Promise<string>|null,
     *             inventorySync: Promise<object>|null }}
     */
    async handleEvent(event) {
      const type = event?.type;
      const session = event?.data?.object;
      const sessionId = typeof session?.id === 'string' && session.id ? session.id : null;

      if (!sessionId || (!PAID_EVENTS.has(type) && !FAILED_EVENTS[type])) {
        return { received: true, ignored: true, crmSync: null, inventorySync: null };
      }

      const pago = await ensurePago(session, sessionId);

      if (FAILED_EVENTS[type]) {
        const result = await paymentRepository.markFailed({
          sessionId,
          estado: FAILED_EVENTS[type]
        });
        return { received: true, estado: result.pago?.estado ?? null, crmSync: null, inventorySync: null };
      }

      if (type === 'checkout.session.completed' && session.payment_status !== 'paid') {
        // Pago asincrónico aún en curso: se espera a async_payment_succeeded.
        return { received: true, pending: true, crmSync: null, inventorySync: null };
      }

      // CLP es de cero decimales, así que `amount_total` llega en la misma escala
      // que `ecom_pago.monto` (pesos) y la conciliación es una comparación directa.
      const amountTotal = session.amount_total === undefined || session.amount_total === null
        ? null
        : Number(session.amount_total);

      const result = await paymentRepository.markPaid({ sessionId, amountTotal });
      if (result.transitioned !== true) {
        return {
          received: true,
          transitioned: false,
          reason: result.reason,
          crmSync: null,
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

      // No se espera al CRM ni a Inventario para responder 200 a Stripe: si uno
      // falla, el pago sigue confirmado y no provoca reintentos innecesarios.
      const crmSync = syncCrm(idPedido, idCliente).catch((error) => {
        console.error(`[pagos] CRM no sincronizado para el pedido ${idPedido}: ${error.message}`);
        return 'pending';
      });

      const inventorySync = syncInventoryEgress(idPedido, idCliente).catch((error) => {
        console.error(`[pagos] Egreso de inventario no registrado para el pedido ${idPedido}: ${error.message}`);
        return { status: 'failed' };
      });

      return { received: true, transitioned: true, crmSync, inventorySync };
    }
  };
}