import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttpClient } from '../services/httpClient.js';
import { AppError } from '../lib/errors.js';

const response = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body
});

test('sin allowStatus, un 401 del servicio externo sigue siendo 503', async () => {
  const http = createHttpClient({ fetchImpl: async () => response(401, { ok: false }) });

  await assert.rejects(
    () => http('http://servicio.local/a'),
    (error) => error instanceof AppError
      && error.status === 503
      && error.code === 'UPSTREAM_UNAVAILABLE'
  );
});

test('allowStatus devuelve status y body en vez de lanzar', async () => {
  const http = createHttpClient({
    allowStatus: [401],
    fetchImpl: async () => response(401, { ok: false, motivo: 'credenciales_invalidas' })
  });

  const result = await http('http://servicio.local/a', { method: 'POST', body: { a: 1 } });

  assert.deepEqual(result, { status: 401, body: { ok: false, motivo: 'credenciales_invalidas' } });
});

test('una respuesta 200 sigue devolviendo el body plano', async () => {
  const http = createHttpClient({ fetchImpl: async () => response(200, { ok: true }) });

  assert.deepEqual(await http('http://servicio.local/a'), { ok: true });
});
