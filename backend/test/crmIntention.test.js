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

function createTestApp(crmIntention) {
  return createApp({
    inventory: { mode: 'mock' },
    inventoryMovement: { mode: 'disabled' },
    orders: { mode: 'mock', list: async () => [], get: async () => null },
    crm: { mode: 'disabled', send: async () => 'pending' },
    carts: { mode: 'mock' },
    payments: { mode: 'disabled' },
    paymentRepository: { mode: 'mock' },
    crmIntention
  });
}

async function listen(app, t) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('crmIntention: createApp inicia y conecta el modo mock', () => {
  const app = createTestApp('mock');
  assert.equal(app.locals.crmIntention.mode, 'mock');
});

test('crmIntention: el endpoint registra con identidad autenticada y deduplica reintentos', async t => {
  const base = `${await listen(createTestApp('mock'), t)}/api`;
  const login = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'cliente@lesgo.cl', password: 'password123' })
  }).then(response => response.json());
  const headers = {
    Authorization: `Bearer ${login.token}`,
    'Content-Type': 'application/json'
  };
  const payload = {
    productos: [{ id_producto: 'lego-city-station', cantidad: 2 }],
    monto_total: 179980,
    canal_origen: 'web',
    idempotencyKey: 'crm-intention-checkout-123'
  };

  const firstResponse = await fetch(`${base}/crm/intencion-compra`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  const first = await firstResponse.json();
  const secondResponse = await fetch(`${base}/crm/intencion-compra`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  const second = await secondResponse.json();
  const conflictResponse = await fetch(`${base}/crm/intencion-compra`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...payload, monto_total: 1 })
  });
  const forgedCustomerResponse = await fetch(`${base}/crm/intencion-compra`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...payload, id_cliente: 2, idempotencyKey: 'crm-intention-other-123' })
  });

  assert.equal(firstResponse.status, 201);
  assert.equal(secondResponse.status, 201);
  assert.equal(first.intention.id, second.intention.id);
  assert.equal(conflictResponse.status, 409);
  assert.equal(forgedCustomerResponse.status, 403);
  const list = await fetch(`${base}/crm/intenciones`, { headers }).then(response => response.json());
  assert.equal(list.total, 1);
  assert.equal(list.intenciones[0].id_cliente, 1);
  assert.equal(list.intenciones[0].nombre_cliente, 'Valentina Soto');
});

test('crmIntention: el modo disabled rechaza la intención para bloquear el pedido', async t => {
  const base = `${await listen(createTestApp('disabled'), t)}/api`;
  const login = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'cliente@lesgo.cl', password: 'password123' })
  }).then(response => response.json());
  const response = await fetch(`${base}/crm/intencion-compra`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${login.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      productos: [{ id_producto: 'lego-city-station', cantidad: 1 }],
      monto_total: 89990,
      canal_origen: 'web',
      idempotencyKey: 'crm-intention-checkout-456'
    })
  });

  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CRM_INTENTION_DISABLED');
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