// backend/services/finanzasClient.js
//
// Cliente de salida Ventas -> Finanzas. Envía el evento `cobro.confirmado`
// cuando Stripe confirma el pago, para que Finanzas registre el cobro.
//
// Modos:
// - `http`: POST {FINANZAS_API_URL}{FINANZAS_COBRO_PATH} con `X-Api-Key`.
// - `disabled`: no hay URL o clave configurada; el llamador debe ignorar el
//   evento. Es el modo por defecto y el de tests.
//
// La ruta por defecto es el receptor común de eventos (`/integracion/eventos`),
// que autentica servicio-a-servicio con API Key. Cambiarla a
// `/integracion/ecommerce/cobros` es solo configuración (ver plan 2026-12-10).
import { randomUUID } from 'node:crypto';

const RUTA_POR_DEFECTO = '/api/finanzas/integracion/eventos';
const TIMEOUT_POR_DEFECTO_MS = 5000;

const enteroPositivo = (valor, porDefecto) => {
  const n = Number(valor);
  return Number.isSafeInteger(n) && n > 0 ? n : porDefecto;
};

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ fetchFn?: typeof fetch }} [options]
 */
export function createFinanzasClient(env = process.env, { fetchFn = fetch } = {}) {
  const habilitado = String(env.FINANZAS_INTEGRATION_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
  const base = String(env.FINANZAS_API_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(env.FINANZAS_API_KEY ?? '').trim();

  if (!habilitado || !base || !apiKey) {
    return {
      mode: 'disabled',
      async enviarCobroConfirmado() {
        return { skipped: true };
      }
    };
  }

  const ruta = `/${String(env.FINANZAS_COBRO_PATH ?? RUTA_POR_DEFECTO).trim().replace(/^\/+/, '')}`;
  const timeoutMs = enteroPositivo(env.FINANZAS_API_TIMEOUT_MS, TIMEOUT_POR_DEFECTO_MS);

  return {
    mode: 'http',
    /**
     * Publica el sobre `ecommerce/cobro.confirmado/1`.
     * No lanza por un status HTTP no-2xx: devuelve `{ status, ok, body }` para
     * que el llamador decida (los 4xx no se reintentan).
     *
     * @param {object} datos `CobroConfirmadoDatos` ya validado por el llamador.
     * @returns {Promise<{ status: number, ok: boolean, body: unknown }>}
     */
    async enviarCobroConfirmado(datos) {
      const respuesta = await fetchFn(`${base}${ruta}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': apiKey
        },
        body: JSON.stringify({
          id_evento: randomUUID(),
          tipo: 'cobro.confirmado',
          version: 1,
          fecha: new Date().toISOString(),
          fuente: 'ecommerce',
          datos
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });

      const body = await respuesta.json().catch(() => null);
      return { status: respuesta.status, ok: respuesta.ok, body };
    }
  };
}
