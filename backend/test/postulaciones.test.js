import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { AppError } from '../lib/errors.js';
import { createRrhhAdapter } from '../services/rrhhService.js';

const payload = {
  name: 'Ana',
  surname: 'Pérez',
  email: 'ana@example.com',
  position: 'Vendedora',
  phone: '+56912345678',
  notes: 'Tengo experiencia en atención al cliente'
};

function createTestApp(rrhh) {
  return createApp({
    inventory: { mode: 'mock' },
    inventoryMovement: { mode: 'disabled' },
    orders: { mode: 'mock', list: async () => [], get: async () => null },
    crm: { mode: 'disabled', send: async () => 'pending' },
    carts: { mode: 'mock' },
    payments: { mode: 'disabled' },
    paymentRepository: { mode: 'mock' },
    rrhh
  });
}

async function listen(app, t) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('postulaciones: backend reenvía JSON a RRHH sin requerir token', async t => {
  let upstreamUrl;
  let upstreamOptions;
  const rrhh = createRrhhAdapter({
    RRHH_API_URL: 'http://rrhh.example',
    RRHH_TIMEOUT_MS: '1000'
  }, async (url, options) => {
    upstreamUrl = url;
    upstreamOptions = options;
    return {
      ok: true,
      status: 201,
      json: async () => ({
        id: 123,
        status: 'Recibido',
        message: 'Postulación recibida correctamente.'
      })
    };
  });
  const base = `${await listen(createTestApp(rrhh), t)}/api`;
  const response = await fetch(`${base}/postulaciones`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), {
    id: 123,
    status: 'Recibido',
    message: 'Postulación recibida correctamente.'
  });
  assert.equal(upstreamUrl, 'http://rrhh.example/public/postulaciones');
  assert.equal(upstreamOptions.method, 'POST');
  assert.equal(upstreamOptions.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(upstreamOptions.body), payload);
});

test('postulaciones: propaga el conflicto 409 de RRHH', async t => {
  const rrhh = createRrhhAdapter({ RRHH_API_URL: 'http://rrhh.example' }, async () => ({
    ok: false,
    status: 409,
    json: async () => ({ message: 'Ya existe una postulación.' })
  }));
  const base = `${await listen(createTestApp(rrhh), t)}/api`;
  const response = await fetch(`${base}/postulaciones`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  assert.equal(response.status, 409);
  assert.equal((await response.json()).message, 'Ya existe una postulación.');
});

test('postulaciones: valida los datos antes de contactar RRHH', async t => {
  let forwarded = false;
  const base = `${await listen(createTestApp({
    create: async () => {
      forwarded = true;
      return {};
    }
  }), t)}/api`;
  const response = await fetch(`${base}/postulaciones`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, email: 'correo-inválido' })
  });

  assert.equal(response.status, 400);
  assert.equal(forwarded, false);
});

test('postulaciones: devuelve 503 si RRHH no está configurado', async t => {
  const base = `${await listen(createTestApp(createRrhhAdapter({})), t)}/api`;
  const response = await fetch(`${base}/postulaciones`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'RRHH_NOT_CONFIGURED');
});

test('postulaciones: servicio valida la respuesta del monolito RRHH', async () => {
  const rrhh = createRrhhAdapter({ RRHH_API_URL: 'http://rrhh.example' }, async () => ({
    ok: true,
    status: 201,
    json: async () => ({ id: '123', status: 'Recibido', message: 'Recibido.' })
  }));

  await assert.rejects(rrhh.create(payload), error =>
    error instanceof AppError && error.status === 502 && error.code === 'RRHH_INVALID_RESPONSE'
  );
});
