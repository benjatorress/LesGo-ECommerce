// backend/services/finanzasCobros.js
//
// Emisión del evento `cobro.confirmado` para pagos por transferencia. Se
// comparte entre la confirmación manual (`finanzasIntegrationController`) y el
// alta automática de pedidos (`orderService`), para que Finanzas reciba siempre
// el mismo contrato.

/**
 * Envía `cobro.confirmado` a Finanzas para un pago por transferencia.
 *
 * Nunca lanza: un fallo de Finanzas no debe revertir un pago ya confirmado.
 * Devuelve `'skipped'` si Finanzas está deshabilitado, `'pending'` si el envío
 * falló, o `{ status, ok }` con la respuesta del puente HTTP.
 */
export async function emitirCobroConfirmadoTransferencia({
  finanzas,
  idVenta,
  pedido,
  pagadoEn,
  referencia
}) {
  if (!finanzas || finanzas.mode === 'disabled') {
    return 'skipped';
  }

  const datos = {
    id_venta: idVenta,
    id_pedido: idVenta,
    id_cliente: Number(pedido.id_cliente),
    id_pago: `transfer-${idVenta}`,
    monto_total: Number(pedido.monto_total),
    metodo_pago: 'transferencia',
    estado_pago: 'pagada',
    fecha_confirmacion: pagadoEn,
    referencia_transaccion: referencia ?? `transfer-${idVenta}`
  };

  try {
    const entrega = await finanzas.enviarCobroConfirmado(datos);
    return { status: entrega?.status ?? null, ok: Boolean(entrega?.ok) };
  } catch (error) {
    console.error(
      `[finanzas] cobro.confirmado no enviado para la venta ${idVenta}: ${error.message}`
    );
    return 'pending';
  }
}
