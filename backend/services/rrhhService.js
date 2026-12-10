import { AppError } from '../lib/errors.js';
import { configuredUrl, createHttpClient } from './httpClient.js';

function isPostulacionResponse(value) {
  return typeof value === 'object'
    && value !== null
    && typeof value.id === 'number'
    && typeof value.status === 'string'
    && typeof value.message === 'string';
}

export function createRrhhAdapter(env = process.env, fetchImpl = fetch) {
  const baseUrl = env.RRHH_API_URL?.trim();
  const url = baseUrl ? configuredUrl(baseUrl, '/public/postulaciones') : null;
  const request = createHttpClient({
    timeout: Number(env.RRHH_TIMEOUT_MS || 5000),
    fetchImpl,
    allowStatus: [409]
  });

  return {
    mode: url ? 'http' : 'disabled',
    async create(payload) {
      if (!url) {
        throw new AppError(503, 'RRHH_NOT_CONFIGURED', 'El servicio de postulaciones no está configurado.');
      }

      const result = await request(url, { method: 'POST', body: payload });
      if (
        typeof result === 'object'
        && result !== null
        && 'status' in result
        && typeof result.status === 'number'
        && result.status === 409
      ) {
        const message = typeof result.body?.message === 'string'
          ? result.body.message
          : 'Ya existe una postulación para este correo y cargo.';
        throw new AppError(409, 'POSTULACION_DUPLICATE', message);
      }

      if (!isPostulacionResponse(result)) {
        throw new AppError(502, 'RRHH_INVALID_RESPONSE', 'RRHH devolvió una respuesta inválida.');
      }

      return result;
    }
  };
}
