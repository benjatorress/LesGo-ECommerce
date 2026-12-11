// backend/test/finanzasIntegration.test.js
//
// Integración Finanzas ⇄ Ventas:
// - GET /api/integracion/ventas/:id_venta (validación que consume Finanzas).
// - Cliente de salida `cobro.confirmado` (Ventas -> Finanzas).
// - Enganche en el webhook de Stripe.
// Contrato: docs/plans/2026-12-10-finanzas-evento-cobro-y-validacion.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { createFinanzasClient } from '../services/finanzasClient.js';
import { createStripeWebhookService } from '../services/stripeWebhookService.js';

const API_KEY = 'clave-servicio-finanzas-0123456789abcdef';

const pedidoDeEjemplo = (overrides = {}) => ({
  id_pedido: 10294,
  estado: 'pagada',
  fecha_pedido: '2026-12-09',
  pagado_en: '2026-12-09T15:30:00.000Z',
  monto_total: 120000,
  metodo_pago: 'tarjeta',
  observaciones: '',
  cliente: { id_cliente: 15, nombre: 'Martín Almeyda', rut: '17.291.844-3', telefono: '+56912345678' },
  direccion_entrega: {
    calle: 'Av. Cuatro Esquinas 1420',
    numero: null,
    depto: null,
    referencia: null,
    comuna: 'La Serena',
    region: 'Coquimbo'
  },
  envio_seleccionado: { transportista_id: null, servicio_id: null },
  productos: [
    { id_producto: 112, sku: '10294-1', nombre: 'Titanic', cantidad: 1, precio_unitario: 120000 }
  ],
  ...overrides
});

// Lector falso: registra los ids consultados y permite forzar errores.
const lectorFalso = (overrides = {}) => {
  const state = { consultas: [] };
  const reader = {
    mode: 'postgres',
    async listPaid() {
      return { total: 0, pedidos: [] };
    },
    async getById(idPedido) {
      state.consultas.push(idPedido);
      if (idPedido === 10294) {
        return pedidoDeEjemplo();
      }
      if (idPedido === 200) {
        return pedidoDeEjemplo({ id_pedido: 200, estado: 'pendiente', pagado_en: null });
      }
      return null;
    },
    ...overrides
  };
  return { reader, state };
};

const servidor = async (t, { reader, apiKey = API_KEY } = {}) => {
  const app = createApp({ logisticaOrders: reader, finanzasIntegrationApiKey: apiKey });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/integracion/ventas`;
};

const get = (url, headers = {}) => fetch(url, { headers });

// --- GET de validación ------------------------------------------------------

test('validación: 401 sin token y 401 con token incorrecto', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const sinToken = await get(`${base}/10294`);
  assert.equal(sinToken.status, 401);
  assert.equal((await sinToken.json()).code, 'UNAUTHENTICATED');

  const tokenIncorrecto = await get(`${base}/10294`, { Authorization: `Bearer ${API_KEY}-otro` });
  assert.equal(tokenIncorrecto.status, 401);
  assert.equal((await tokenIncorrecto.json()).code, 'UNAUTHENTICATED');
});

test('validación: 503 cerrado si la clave de integración no está configurada', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader, apiKey: '' });

  const response = await get(`${base}/10294`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'INTEGRATION_NOT_CONFIGURED');
});

test('validación: acepta X-Api-Key además de Authorization Bearer', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const porHeader = await get(`${base}/10294`, { 'X-Api-Key': API_KEY });
  assert.equal(porHeader.status, 200);

  const porBearer = await get(`${base}/10294`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(porBearer.status, 200);
});

test('validación: 200 con la forma exacta que espera Finanzas', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const response = await get(`${base}/10294`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/json/);

  const body = await response.json();
  // PuenteHttp de Finanzas compara `id` con el solicitado y exige `habilitada`
  // booleana; el resto de campos van como string.
  assert.deepEqual(body, {
    id: '10294',
    habilitada: true,
    id_pedido: '10294',
    id_cliente: '15',
    monto_total: '120000'
  });
});

test('validación: un pedido no pagado responde 200 con habilitada=false', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const body = await get(`${base}/200`, { Authorization: `Bearer ${API_KEY}` }).then((r) => r.json());
  assert.equal(body.id, '200');
  assert.equal(body.habilitada, false);
});

test('validación: 404 VENTA_INEXISTENTE si el pedido no existe', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const response = await get(`${base}/999999`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'VENTA_INEXISTENTE');
});

test('validación: 400 INVALID_SALE_ID con id no numérico o cero', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const noNumerico = await get(`${base}/abc`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(noNumerico.status, 400);
  assert.equal((await noNumerico.json()).code, 'INVALID_SALE_ID');

  const cero = await get(`${base}/0`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(cero.status, 400);
  assert.equal((await cero.json()).code, 'INVALID_SALE_ID');
});

test('validación: un fallo del lector responde 503 SALES_UNAVAILABLE', async (t) => {
  const { reader } = lectorFalso({
    async getById() {
      throw new Error('BD caída');
    }
  });
  const base = await servidor(t, { reader });

  const response = await get(`${base}/10294`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'SALES_UNAVAILABLE');
});

test('health informa el modo del cliente de Finanzas', async (t) => {
  const app = createApp({
    logisticaOrders: lectorFalso().reader,
    finanzasIntegrationApiKey: API_KEY
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const health = await fetch(`http://127.0.0.1:${server.address().port}/api/health`).then((r) => r.json());
  assert.ok(['http', 'disabled'].includes(health.finanzas));
});

// --- Cliente de salida (Ventas -> Finanzas) ---------------------------------

const fetchEspia = (respuesta = { status: 201, ok: true, body: { resultado: 'ok' } }) => {
  const calls = [];
  const fetchFn = async (url, options) => {
    calls.push({ url, options });
    return {
      status: respuesta.status,
      ok: respuesta.ok,
      async json() {
        return respuesta.body;
      }
    };
  };
  return { calls, fetchFn };
};

test('cliente: queda disabled sin URL, sin clave o con la integración apagada', async () => {
  for (const env of [
    {},
    { FINANZAS_API_KEY: 'k' },
    { FINANZAS_API_URL: 'http://finanzas:3005' },
    { FINANZAS_API_URL: 'http://finanzas:3005', FINANZAS_API_KEY: 'k', FINANZAS_INTEGRATION_ENABLED: 'false' }
  ]) {
    const client = createFinanzasClient(env);
    assert.equal(client.mode, 'disabled');
    assert.deepEqual(await client.enviarCobroConfirmado({ id_venta: 1 }), { skipped: true });
  }
});

test('cliente: POST al receptor de eventos con X-Api-Key y el sobre completo', async () => {
  const { calls, fetchFn } = fetchEspia();
  const client = createFinanzasClient({
    FINANZAS_API_URL: 'http://finanzas:3005/',
    FINANZAS_API_KEY: 'clave-finanzas',
    FINANZAS_COBRO_PATH: 'integracion/eventos'
  }, { fetchFn });

  assert.equal(client.mode, 'http');

  const datos = {
    id_venta: 10294,
    id_pedido: 10294,
    id_cliente: 15,
    id_pago: '501',
    monto_total: 120000,
    metodo_pago: 'tarjeta',
    estado_pago: 'pagada',
    fecha_confirmacion: '2026-12-09T15:30:00.000Z',
    referencia_transaccion: 'pi_123'
  };

  const resultado = await client.enviarCobroConfirmado(datos);
  assert.deepEqual(resultado, { status: 201, ok: true, body: { resultado: 'ok' } });

  assert.equal(calls.length, 1);
  const { url, options } = calls[0];
  // La barra inicial de la ruta se normaliza: una sola entre base y ruta.
  assert.equal(url, 'http://finanzas:3005/integracion/eventos');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.equal(options.headers['X-Api-Key'], 'clave-finanzas');

  const sobre = JSON.parse(options.body);
  assert.equal(sobre.tipo, 'cobro.confirmado');
  assert.equal(sobre.version, 1);
  assert.equal(sobre.fuente, 'ecommerce');
  assert.match(sobre.id_evento, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.match(sobre.fecha, /Z$/);
  assert.deepEqual(sobre.datos, datos);
});

test('cliente: ruta por defecto apunta a /api/finanzas/integracion/eventos', async () => {
  const { calls, fetchFn } = fetchEspia();
  const client = createFinanzasClient({
    FINANZAS_API_URL: 'http://finanzas:3005',
    FINANZAS_API_KEY: 'clave-finanzas'
  }, { fetchFn });

  await client.enviarCobroConfirmado({ id_venta: 1 });
  assert.equal(calls[0].url, 'http://finanzas:3005/api/finanzas/integracion/eventos');
});

test('cliente: un 4xx se devuelve sin lanzar (no se reintenta)', async () => {
  const { fetchFn } = fetchEspia({ status: 400, ok: false, body: { code: 'VALIDATION_ERROR' } });
  const client = createFinanzasClient({
    FINANZAS_API_URL: 'http://finanzas:3005',
    FINANZAS_API_KEY: 'clave-finanzas'
  }, { fetchFn });

  const resultado = await client.enviarCobroConfirmado({ id_venta: 1 });
  assert.deepEqual(resultado, { status: 400, ok: false, body: { code: 'VALIDATION_ERROR' } });
});

// --- Enganche en el webhook de Stripe ---------------------------------------

const eventoCobrado = (overrides = {}) => ({
  id: 'evt_checkout_session_completed',
  type: 'checkout.session.completed',
  data: {
    object: {
      id: 'cs_test_1',
      payment_status: 'paid',
      amount_total: 120000,
      payment_intent: 'pi_123',
      metadata: { id_pedido: '10294', monto: '120000', id_cliente: '15' },
      ...overrides
    }
  }
});

const setupWebhook = ({ conIdClienteEnPago = true, finanzas } = {}) => {
  const base = {
    id_pago: 501,
    id_pedido: 10294,
    stripe_session_id: 'cs_test_1',
    estado: 'abierta',
    monto: 120000,
    pagado_en: null
  };
  const pago = conIdClienteEnPago ? { ...base, id_cliente: 15 } : base;
  const state = { markPaid: 0, crmCalls: 0 };

  const paymentRepository = {
    async findBySession(sessionId) {
      return sessionId === pago.stripe_session_id ? { ...pago } : null;
    },
    async insertFromWebhook() {
      throw new Error('no debería insertarse desde el webhook');
    },
    async findOpenByOrder() {
      return null;
    },
    async markPaid() {
      state.markPaid += 1;
      const pagada = { ...pago, estado: 'pagada', pagado_en: '2026-12-09T15:30:00.000Z' };
      if (state.markPaid > 1) {
        return { transitioned: false, pago: pagada, reason: 'already_paid' };
      }
      return { transitioned: true, pago: pagada };
    }
  };

  const orders = {
    mode: 'mock',
    async markPaid() {
      return true;
    },
    async get() {
      // Sin evento CRM pendiente: `syncCrm` corta con 'skipped'.
      return null;
    },
    async markCrm() {},
    async markCancelled() {}
  };

  const crm = {
    async send() {
      state.crmCalls += 1;
      return 'mock';
    }
  };

  return { state, paymentRepository, orders, crm };
};

const finanzasEspia = (impl) => {
  const state = { llamadas: [] };
  return {
    state,
    client: {
      mode: 'http',
      async enviarCobroConfirmado(datos) {
        state.llamadas.push(datos);
        return impl ? impl(datos) : { status: 201, ok: true, body: { id: 'evt' } };
      }
    }
  };
};

test('webhook: al confirmar el pago envía cobro.confirmado con los datos conciliados', async () => {
  const { paymentRepository, orders, crm } = setupWebhook();
  const { state: finanzasState, client: finanzas } = finanzasEspia();

  const service = createStripeWebhookService({ paymentRepository, orders, crm, finanzas });
  const result = await service.handleEvent(eventoCobrado());

  assert.equal(result.received, true);
  assert.equal(result.transitioned, true);
  assert.deepEqual(await result.finanzasSync, { status: 201, ok: true, body: { id: 'evt' } });

  assert.equal(finanzasState.llamadas.length, 1);
  assert.deepEqual(finanzasState.llamadas[0], {
    id_venta: 10294,
    id_pedido: 10294,
    id_cliente: 15,
    id_pago: '501',
    monto_total: 120000,
    metodo_pago: 'tarjeta',
    estado_pago: 'pagada',
    fecha_confirmacion: '2026-12-09T15:30:00.000Z',
    referencia_transaccion: 'pi_123'
  });
});

test('webhook: usa id_cliente de la sesión cuando el pago no lo trae (Postgres)', async () => {
  const { paymentRepository, orders, crm } = setupWebhook({ conIdClienteEnPago: false });
  const { state: finanzasState, client: finanzas } = finanzasEspia();

  const service = createStripeWebhookService({ paymentRepository, orders, crm, finanzas });
  const result = await service.handleEvent(eventoCobrado());

  assert.equal((await result.finanzasSync).ok, true);
  assert.equal(finanzasState.llamadas[0].id_cliente, 15);
});

test('webhook: si Finanzas falla, el pago sigue confirmado y finanzasSync resuelve pending', async () => {
  const { paymentRepository, orders, crm } = setupWebhook();
  const { client: finanzas } = finanzasEspia(async () => {
    throw new Error('Finanzas caída');
  });

  const service = createStripeWebhookService({ paymentRepository, orders, crm, finanzas });
  const result = await service.handleEvent(eventoCobrado());

  assert.equal(result.received, true);
  assert.equal(result.transitioned, true);
  assert.equal(await result.finanzasSync, 'pending');
});

test('webhook: un replay no reenvía el evento a Finanzas', async () => {
  const { paymentRepository, orders, crm } = setupWebhook();
  const { state: finanzasState, client: finanzas } = finanzasEspia();

  const service = createStripeWebhookService({ paymentRepository, orders, crm, finanzas });
  await service.handleEvent(eventoCobrado());
  const replay = await service.handleEvent(eventoCobrado());

  assert.equal(replay.transitioned, false);
  assert.equal(replay.finanzasSync, null);
  assert.equal(finanzasState.llamadas.length, 1);
});

test('webhook: sin cliente de Finanzas o disabled no se envía nada', async () => {
  for (const finanzas of [
    undefined,
    { mode: 'disabled', async enviarCobroConfirmado() { throw new Error('no debería llamarse'); } }
  ]) {
    const { paymentRepository, orders, crm } = setupWebhook();
    const service = createStripeWebhookService({ paymentRepository, orders, crm, finanzas });
    const result = await service.handleEvent(eventoCobrado());

    assert.equal(result.transitioned, true);
    assert.equal(result.finanzasSync, null);
  }
});
