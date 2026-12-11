import { AppError } from '../lib/errors.js';
import { configuredUrl, createHttpClient } from './httpClient.js';

export function createCrmMetricsAdapter(env = process.env, fetchImpl = fetch) {
  const baseUrl = env.CRM_API_URL?.trim();
  const request = createHttpClient({
    timeout: Number(env.CRM_METRICS_TIMEOUT_MS || env.CRM_TIMEOUT_MS || 5000),
    fetchImpl
  });

  return {
    mode: baseUrl ? 'http' : 'disabled',
    async countClientsServed(employeeId, accessToken) {
      if (!baseUrl) {
        throw new AppError(503, 'CRM_METRICS_NOT_CONFIGURED', 'La consulta de métricas de CRM no está configurada.');
      }
      if (!Number.isInteger(employeeId) || employeeId < 1 || typeof accessToken !== 'string' || !accessToken) {
        throw new AppError(401, 'UNAUTHENTICATED', 'La sesión de RRHH no es válida.');
      }

      const url = configuredUrl(baseUrl, `/api/interacciones?idEmpleado=${employeeId}`);
      const interactions = await request(url, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (!Array.isArray(interactions)) {
        throw new AppError(502, 'CRM_METRICS_INVALID_RESPONSE', 'CRM devolvió un formato inválido para las interacciones.');
      }

      const clients = new Set();
      for (const interaction of interactions) {
        const clientId = interaction?.idCliente;
        if (!Number.isInteger(clientId) || clientId < 1) {
          throw new AppError(502, 'CRM_METRICS_INVALID_RESPONSE', 'CRM devolvió una interacción sin un cliente válido.');
        }
        clients.add(clientId);
      }
      return clients.size;
    }
  };
}
