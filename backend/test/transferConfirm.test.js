// backend/test/transferConfirm.test.js
//
// Confirmación manual de pagos por transferencia:
// POST /api/integracion/ventas/:id_venta/confirmar-pago
// - Transiciona el pedido `Pendiente` -> `Pagada` y registra `pagado_en`.
// - Publica `cobro.confirmado` con `metodo_pago: 'transferencia'`.
// - Es idempotente y no revierte el pago si Finanzas falla.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { createMockOrderRepository } from '../repositories/orderRepository.js';

const API_KEY = 'clave-servicio-finanzas-0123456789abcdef';

const pedidoTransferencia = (overrides = {}) => ({
  id_pedido: 10294,
  id_cliente: 15,
  fecha_pedido: '2026-12-09',
  monto_total: 120000,
  estado: 'Pendiente',
  metodo_pago: 'transferencia',
  ...overrides
});

// Repositorio real en memoria con un pedido de transferencia inyectado, para
// ejercitar la lógica de `confirmTransfer` (no un stub).
const repoConPedidos = (pedidos, detalles = []) => createMockOrderRepository({ pedidos, detalles });

const lectorFalso = () => ({
  mode: 'mock',
  async listPaid() {
    return { total: 0, pedidos: [] };
  },
  async getById() {
    return null;
  }
});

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

const servidor = async (t, { orders, finanzas, inventoryMovement, apiKey = API_KEY } = {}) => {
  const app = createApp({
    orders,
    finanzas,
    inventoryMovement,
    logisticaOrders: lectorFalso(),
    finanzasIntegrationApiKey: apiKey
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/integracion/ventas`;
};

const confirmar = (base, id = '10294', { body, headers = {} } = {}) => fetch(
  `${base}/${id}/confirmar-pago`,
  {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  }
);

// --- Autenticación ----------------------------------------------------------

test('transferencia: 401 sin token y con token incorrecto', async (t) => {
  const orders = repoConPedidos([pedidoTransferencia()]);
  const base = await servidor(t, { orders });

  const sinToken = await fetch(`${base}/10294/confirmar-pago`, { method: 'POST' });
  assert.equal(sinToken.status, 401);
  assert.equal((await sinToken.json()).code, 'UNAUTHENTICATED');

  const malo = await confirmar(base, '10294', { headers: { Authorization: 'Bearer otro-token' } });
  assert.equal(malo.status, 401);
  assert.equal((await malo.json()).code, 'UNAUTHENTICATED');
});

test('transferencia: 503 cerrado si la clave de integración no está configurada', async (t) => {
  const orders = repoConPedidos([pedidoTransferencia()]);
  const base = await servidor(t, { orders, apiKey: '' });

  const response = await confirmar(base);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'INTEGRATION_NOT_CONFIGURED');
});

// --- Confirmación -----------------------------------------------------------

test('transferencia: confirma el pedido, lo marca Pagada y emite cobro.confirmado', async (t) => {
  const pedidos = [pedidoTransferencia()];
  const orders = repoConPedidos(pedidos, [
    { id_pedido: 10294, id_producto: 'lego-city-station', cantidad: 2, precio_unitario: 89990 }
  ]);
  const reservas = [];
  const inventoryMovement = {
    mode: 'mock',
    async reserve(input) {
      reservas.push(input);
      return { status: 'reserved' };
    }
  };
  const { state, client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas, inventoryMovement });

  const response = await confirmar(base);
  assert.equal(response.status, 200);
  const body = await response.json();

  assert.equal(body.success, true);
  assert.equal(body.ya_confirmado, false);
  assert.equal(body.id_venta, '10294');
  assert.equal(body.id_pedido, '10294');
  assert.equal(body.id_pago, 'transfer-10294');
  assert.deepEqual(body.evento, { status: 201, ok: true });
  assert.match(body.pagado_en, /Z$/);

  // El pedido quedó Pagada con el `pagado_en` informado.
  assert.equal(pedidos[0].estado, 'Pagada');
  assert.equal(pedidos[0].pagado_en, body.pagado_en);
  assert.deepEqual(reservas, [{
    idPedido: 10294,
    lineas: [{ id_producto: 'lego-city-station', cantidad: 2 }]
  }]);

  // El evento lleva el contrato que espera Finanzas.
  assert.equal(state.llamadas.length, 1);
  assert.deepEqual(state.llamadas[0], {
    id_venta: 10294,
    id_pedido: 10294,
    id_cliente: 15,
    id_pago: 'transfer-10294',
    monto_total: 120000,
    metodo_pago: 'transferencia',
    estado_pago: 'pagada',
    fecha_confirmacion: body.pagado_en,
    referencia_transaccion: 'transfer-10294'
  });
});

test('transferencia: si falla la reserva, la confirmación repetida reintenta', async (t) => {
  const pedidos = [pedidoTransferencia()];
  const orders = repoConPedidos(pedidos, [
    { id_pedido: 10294, id_producto: 'lego-city-station', cantidad: 2, precio_unitario: 89990 }
  ]);
  let reserveCalls = 0;
  const inventoryMovement = {
    mode: 'mock',
    async reserve() {
      reserveCalls += 1;
      if (reserveCalls === 1) {
        throw new Error('Inventario temporalmente caído');
      }
      return { status: 'reserved' };
    }
  };
  const { state, client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas, inventoryMovement });

  const first = await confirmar(base);
  assert.equal(first.status, 500);
  assert.equal((await first.json()).code, 'INVENTORY_RESERVATION_FAILED');
  assert.equal(pedidos[0].estado, 'Pagada');
  assert.equal(state.llamadas.length, 0);

  const retry = await confirmar(base);
  assert.equal(retry.status, 200);
  assert.equal(reserveCalls, 2);
  assert.equal(state.llamadas.length, 1);
});

test('transferencia: usa fecha_confirmacion y referencia_transaccion del body', async (t) => {
  const pedidos = [pedidoTransferencia()];
  const orders = repoConPedidos(pedidos);
  const { state, client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas });

  const response = await confirmar(base, '10294', {
    body: {
      fecha_confirmacion: '2026-12-08T10:00:00Z',
      referencia_transaccion: 'TRX-987654'
    }
  });
  assert.equal(response.status, 200);

  assert.equal(state.llamadas[0].fecha_confirmacion, '2026-12-08T10:00:00.000Z');
  assert.equal(state.llamadas[0].referencia_transaccion, 'TRX-987654');
  assert.equal(pedidos[0].pagado_en, '2026-12-08T10:00:00.000Z');
});

test('transferencia: es idempotente (segunda llamada ya_confirmado, pagado_en estable)', async (t) => {
  const pedidos = [pedidoTransferencia()];
  const orders = repoConPedidos(pedidos);
  const { state, client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas });

  const primera = await confirmar(base).then((r) => r.json());
  const segundaResponse = await confirmar(base);
  assert.equal(segundaResponse.status, 200);
  const segunda = await segundaResponse.json();

  assert.equal(segunda.ya_confirmado, true);
  // El `pagado_en` se conserva entre llamadas.
  assert.equal(segunda.pagado_en, primera.pagado_en);
  assert.equal(pedidos[0].estado, 'Pagada');
  // Se reemite el evento: Finanzas deduplica por `id_pago`.
  assert.equal(state.llamadas.length, 2);
  assert.equal(state.llamadas[1].id_pago, 'transfer-10294');
});

test('transferencia: 409 si el pedido no es de transferencia', async (t) => {
  const orders = repoConPedidos([pedidoTransferencia({ metodo_pago: 'tarjeta' })]);
  const { state, client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas });

  const response = await confirmar(base);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'PAYMENT_METHOD_NOT_SUPPORTED');
  assert.equal(state.llamadas.length, 0);
});

test('transferencia: 409 si el pedido no está pendiente (p. ej. cancelado)', async (t) => {
  const orders = repoConPedidos([pedidoTransferencia({ estado: 'Cancelado' })]);
  const { state, client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas });

  const response = await confirmar(base);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'ORDER_NOT_PAYABLE');
  assert.equal(state.llamadas.length, 0);
});

test('transferencia: 404 si la venta no existe', async (t) => {
  const orders = repoConPedidos([pedidoTransferencia()]);
  const { client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas });

  const response = await confirmar(base, '999999');
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'VENTA_INEXISTENTE');
});

test('transferencia: 400 INVALID_SALE_ID con id no numérico o cero', async (t) => {
  const orders = repoConPedidos([pedidoTransferencia()]);
  const { client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas });

  const noNumerico = await confirmar(base, 'abc');
  assert.equal(noNumerico.status, 400);
  assert.equal((await noNumerico.json()).code, 'INVALID_SALE_ID');

  const cero = await confirmar(base, '0');
  assert.equal(cero.status, 400);
  assert.equal((await cero.json()).code, 'INVALID_SALE_ID');
});

test('transferencia: 400 INVALID_CONFIRMATION_DATE con fecha inválida', async (t) => {
  const orders = repoConPedidos([pedidoTransferencia()]);
  const { client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas });

  const response = await confirmar(base, '10294', { body: { fecha_confirmacion: 'no-es-fecha' } });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'INVALID_CONFIRMATION_DATE');
});

test('transferencia: si Finanzas falla, responde 200 evento pending y el pedido queda Pagada', async (t) => {
  const pedidos = [pedidoTransferencia()];
  const orders = repoConPedidos(pedidos);
  const { client: finanzas } = finanzasEspia(async () => {
    throw new Error('Finanzas caída');
  });
  const base = await servidor(t, { orders, finanzas });

  const response = await confirmar(base);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.evento, 'pending');
  assert.equal(pedidos[0].estado, 'Pagada');
});

test('transferencia: con Finanzas disabled responde evento skipped', async (t) => {
  const pedidos = [pedidoTransferencia()];
  const orders = repoConPedidos(pedidos);
  const finanzas = {
    mode: 'disabled',
    async enviarCobroConfirmado() {
      throw new Error('no debería llamarse');
    }
  };
  const base = await servidor(t, { orders, finanzas });

  const response = await confirmar(base);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).evento, 'skipped');
  assert.equal(pedidos[0].estado, 'Pagada');
});

test('transferencia: 503 SALES_UNAVAILABLE si el repositorio falla', async (t) => {
  const orders = {
    mode: 'mock',
    async confirmTransfer() {
      throw new Error('BD caída');
    }
  };
  const { client: finanzas } = finanzasEspia();
  const base = await servidor(t, { orders, finanzas });

  const response = await confirmar(base);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'SALES_UNAVAILABLE');
});
