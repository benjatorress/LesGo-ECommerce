import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { createCrmIntentionAdapter } from '../services/crmIntentionService.js';

const baseIntention = {
  id_cliente: 1,
  nombre_cliente: 'Valentina Soto',
  email: 'cliente@lesgo.cl',
  rut: '20.345.678-9',
  productos: [{ id_producto: 'lego-city-station', cantidad: 2 }],
  monto_total: 179980,
  canal_origen: 'web'
};

test('crmIntention: createApp inicia y conecta el modo mock', () => {
  const app = createApp({
    inventory: { mode: 'mock' },
    inventoryMovement: { mode: 'disabled' },
    orders: { mode: 'mock', list: async () => [], get: async () => null },
    crm: { mode: 'disabled', send: async () => 'pending' },
    carts: { mode: 'mock' },
    payments: { mode: 'disabled' },
    paymentRepository: { mode: 'mock' },
    crmIntention: 'mock'
  });

  assert.equal(app.locals.crmIntention.mode, 'mock');
});

test('crmIntention: modo disabled no registra nada', async () => {
  const adapter = createCrmIntentionAdapter({ CRM_INTENTION_MODE: 'disabled' });
  assert.equal(adapter.mode, 'disabled');
  const result = await adapter.send(baseIntention, 'key-1');
  assert.equal(result.status, 'disabled');
  assert.equal(result.mode, 'disabled');
});

test('crmIntention: modo mock guarda localmente y retorna id', async () => {
  const adapter = createCrmIntentionAdapter({ CRM_INTENTION_MODE: 'mock' });
  assert.equal(adapter.mode, 'mock');
  const result = await adapter.send(baseIntention, 'key-mock-1');
  assert.equal(result.status, 'registrado');
  assert.equal(result.mode, 'mock');
  assert.ok(result.id);
  assert.ok(result.id.startsWith('intention_'));

  const list = await adapter.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, result.id);
  assert.equal(list[0].nombre_cliente, 'Valentina Soto');
  assert.equal(list[0].monto_total, 179980);
});

test('crmIntention: modo mock obtener por id', async () => {
  const adapter = createCrmIntentionAdapter({ CRM_INTENTION_MODE: 'mock' });
  const result = await adapter.send(baseIntention, 'key-get-1');
  const found = await adapter.get(result.id);
  assert.ok(found);
  assert.equal(found.id, result.id);
  assert.equal(found.email, 'cliente@lesgo.cl');

  const notFound = await adapter.get('no-existe');
  assert.equal(notFound, null);
});

test('crmIntention: modo mock lista ordenada por fecha descendente', async () => {
  const adapter = createCrmIntentionAdapter({ CRM_INTENTION_MODE: 'mock' });
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  await adapter.send({ ...baseIntention, nombre_cliente: 'A' }, 'key-a');
  await sleep(10);
  await adapter.send({ ...baseIntention, nombre_cliente: 'B' }, 'key-b');
  await sleep(10);
  await adapter.send({ ...baseIntention, nombre_cliente: 'C' }, 'key-c');

  const list = await adapter.list();
  assert.equal(list.length, 3);
  assert.equal(list[0].nombre_cliente, 'C');
  assert.equal(list[1].nombre_cliente, 'B');
  assert.equal(list[2].nombre_cliente, 'A');
});

test('crmIntention: modo mock rechaza listar/get si no es mock', async () => {
  const adapter = createCrmIntentionAdapter({ CRM_INTENTION_MODE: 'disabled' });
  await assert.rejects(adapter.list(), { code: 'NOT_AVAILABLE' });
  await assert.rejects(adapter.get('x'), { code: 'NOT_AVAILABLE' });
});

test('crmIntention: modo http lanza error si no hay idempotency support', () => {
  assert.throws(
    () => createCrmIntentionAdapter({ CRM_INTENTION_MODE: 'http' }),
    { message: /CRM_INTENTION_IDEMPOTENCY_SUPPORTED/ }
  );
});

test('crmIntention: modo http requiere URL y path configurados', () => {
  assert.throws(
    () =>
      createCrmIntentionAdapter({
        CRM_INTENTION_MODE: 'http',
        CRM_INTENTION_IDEMPOTENCY_SUPPORTED: 'true'
      }),
    { message: /Falta URL o ruta/ }
  );
});

test('crmIntention: modo http envía intención con token y clave de idempotencia', async () => {
  let requestUrl;
  let requestOptions;
  const adapter = createCrmIntentionAdapter({
    CRM_INTENTION_MODE: 'http',
    CRM_INTENTION_IDEMPOTENCY_SUPPORTED: 'true',
    CRM_INTENTION_API_URL: 'https://crm.example',
    CRM_INTENTION_PATH: '/api/v1/intentions',
    CRM_INTENTION_API_TOKEN: 'test-token'
  }, async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return { ok: true, status: 200, json: async () => ({}) };
  });

  const result = await adapter.send(baseIntention, 'stable-key');

  assert.equal(result.status, 'synced');
  assert.equal(requestUrl, 'https://crm.example/api/v1/intentions');
  assert.equal(requestOptions.method, 'POST');
  assert.equal(requestOptions.headers.Authorization, 'Bearer test-token');
  assert.equal(requestOptions.headers['Idempotency-Key'], 'stable-key');
  assert.deepEqual(JSON.parse(requestOptions.body), {
    ...baseIntention,
    idempotencyKey: 'stable-key'
  });
});