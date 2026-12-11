import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../lib/errors.js';
import { createCrmMetricsAdapter } from '../services/crmMetricsService.js';

test('cuenta clientes únicos con interacciones CRM del empleado autenticado', async () => {
  const calls = [];
  const adapter = createCrmMetricsAdapter(
    { CRM_API_URL: 'http://crm.local:3000' },
    async (url, options) => {
      calls.push({ url, options });
      return Response.json([
        { idCliente: 12, idEmpleado: 42 },
        { idCliente: 12, idEmpleado: 42 },
        { idCliente: 27, idEmpleado: 42 }
      ]);
    }
  );

  const count = await adapter.countClientsServed(42, 'jwt-rrhh');

  assert.equal(count, 2);
  assert.equal(calls[0].url, 'http://crm.local:3000/api/interacciones?idEmpleado=42');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer jwt-rrhh');
});

test('rechaza respuestas CRM que no traen interacciones válidas', async () => {
  const adapter = createCrmMetricsAdapter(
    { CRM_API_URL: 'http://crm.local:3000' },
    async () => Response.json([{ idEmpleado: 42 }])
  );

  await assert.rejects(
    adapter.countClientsServed(42, 'jwt-rrhh'),
    error => error instanceof AppError
      && error.status === 502
      && error.code === 'CRM_METRICS_INVALID_RESPONSE'
  );
});
