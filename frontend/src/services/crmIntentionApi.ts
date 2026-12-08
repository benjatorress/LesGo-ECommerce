import { request } from './http';

export interface NuevaIntencionCompra {
  productos: { id_producto: string; cantidad: number }[];
  monto_total: number;
  canal_origen: 'web';
}

type IntentionStatus = 'registrado' | 'synced';

function isAcceptedStatus(value: unknown): value is IntentionStatus {
  return value === 'registrado' || value === 'synced';
}

export async function registrarIntencionCompraApi(
  payload: NuevaIntencionCompra,
  checkoutKey: string
): Promise<{ id: string; status: IntentionStatus }> {
  const data = await request('/crm/intencion-compra', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...payload,
      idempotencyKey: `crm-intention-${checkoutKey}`
    })
  });

  const intention = data.intention;
  if (!intention || typeof intention !== 'object') {
    throw new Error('El servidor no devolvió una intención de compra válida.');
  }
  const result = intention as Record<string, unknown>;
  if (typeof result.id !== 'string' || !isAcceptedStatus(result.status)) {
    throw new Error('No se pudo registrar la intención de compra para CRM.');
  }
  return { id: result.id, status: result.status };
}
