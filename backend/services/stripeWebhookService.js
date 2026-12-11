import { AppError } from '../lib/errors.js';

// Eventos que confirman el cobro. `completed` sólo cuenta si el pago ya está
// `paid`: con métodos asincrónicos llega primero en `unpaid` y confirma después
// `async_payment_succeeded`.
const PAID_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded'
]);

// Eventos que cierran el intento sin cobrar: el pedido pasa a `Cancelado` y se
// libera la reserva. Si el cliente ya había cancelado desde el navegador, el
// pago queda `cancelada` y no se vuelve a liberar.
const FAILED_EVENTS = {
  'checkout.session.async_payment_failed': 'fallida',
  'checkout.session.expired': 'expirada'
};

/**
 * Procesa eventos de Stripe de forma idempotente: la transición a `pagada` del
 * repositorio devuelve `transitioned: true` sólo la primera vez, y el CRM se
 * sincroniza una única vez en ese caso. Al pagar no se toca Inventario: la
 * reserva queda PENDIENTE hasta el despacho de Logística.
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

  return {
    /**
     * @returns {{ received: true, ignored?: true, pending?: boolean, transitioned?: boolean,
     *             estado?: string|null, reason?: string, crmSync: Promise<string>|null,
     *             finanzasSync: Promise<object|string>|null,
     *             inventorySync: Promise<object>|null }}
     */
    async handleEvent(event) {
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
        // que el cliente ya canceló desde el navegador (la reserva ya se liberó).
        if (pagoCerrado && !['pagada', 'revision', 'cancelada'].includes(pagoCerrado.estado)) {
          // Salvaguarda: si hay un intento más nuevo abierto, este evento es viejo.
          const abierto = await paymentRepository.findOpenByOrder(pagoCerrado.id_pedido);
          if (!abierto || abierto.stripe_session_id === sessionId) {
            try {
              // Si la liberación falla se propaga como 500: Stripe reintenta el
              // webhook hasta que la liberación se consiga (Inventario no expira).
              await releaseReservation(pagoCerrado.id_pedido);
            } catch (error) {
              throw new AppError(500, error?.code ?? 'INVENTORY_RELEASE_FAILED', error?.message ?? 'No se pudo liberar la reserva.');
            }
            // Cierra el pedido pendiente para no dejarlo zombi cuando el cliente
            // no pasó por `cancel_url` (botón atrás, pestaña cerrada).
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
      if (result.transitioned !== true) {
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

      // No se espera al CRM ni a Finanzas/Inventario para responder 200 a Stripe:
      // si uno falla, el pago sigue confirmado y no provoca reintentos
      // innecesarios. El evento `cobro.confirmado` se envía sólo si Finanzas
      // está configurado y hay datos conciliables.
      const crmSync = syncCrm(idPedido, idCliente).catch((error) => {
        console.error(`[pagos] CRM no sincronizado para el pedido ${idPedido}: ${error.message}`);
        return 'pending';
      });

      const montoTotal = Number(result.pago?.monto);
      const puedeEnviar = finanzas?.mode === 'http'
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

      // Al pagar no se toca Inventario: la reserva queda PENDIENTE hasta que
      // Logística despache. El egreso (despacho) pertenece a ese flujo.
      return { received: true, transitioned: true, crmSync, finanzasSync, inventorySync: null };
    }
  };
}