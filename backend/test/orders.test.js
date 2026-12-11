import test from 'node:test';
import assert from 'node:assert/strict';
import { afterEach } from 'node:test';
import { AppError } from '../lib/errors.js';
import { createOrder, visualOrder } from '../services/orderService.js';
import { createMockOrderRepository } from '../repositories/orderRepository.js';
import { createPostgresOrderRepository } from '../repositories/postgresOrderRepository.js';
import { createInventoryService } from '../services/inventoryService.js';
import { createInventoryMovementService } from '../services/inventoryMovementService.js';
import { createCrmAdapter } from '../services/crmService.js';
import { createPedidoReadService } from '../services/pedidosService.js';
import { createApp } from '../app.js';
import { PRODUCTOS } from '../data/productosData.js';

const customer = { id_cliente: 1, nombre: 'Cliente prueba', email: 'test@example.invalid', rut: '12.345.678-5' };
const body = () => ({
  items: [{ id_producto: 'lego-city-station', cantidad: 2 }],
  envio: {
    direccion_entrega: 'Calle 1',
    comuna_entrega: 'Antofagasta',
    ciudad_entrega: 'Antofagasta',
    telefono_contacto: '+56 9 1234 5678',
    rut: '12.345.678-5'
  },
  metodo_pago: 'tarjeta'
});
const stockOriginal = new Map(PRODUCTOS.map((p) => [p.id, p.stock]));
afterEach(() => {
  for (const producto of PRODUCTOS) {
    producto.stock = stockOriginal.get(producto.id);
  }
});
const dependencies = () => ({
  customer,
  key: 'test-key-123',
  inventory: createInventoryService({ INVENTORY_MODE: 'mock' }),
  inventoryMovement: createInventoryMovementService({ INVENTORY_MODE: 'mock' }),
  orders: createMockOrderRepository({ pedidos: [], detalles: [] }),
  crm: createCrmAdapter({ CRM_MODE: 'mock' })
});

test('pedido válido, precio adulterado ignorado, Pendiente y líneas recuperables', async () => {
  const deps = dependencies();
  const payload = body();
  payload.items[0].precio_unitario = 1;
  payload.monto_total = 1;
  const stockAntes = (await deps.inventory.get('lego-city-station')).stock;
  const result = await createOrder({ ...deps, body: payload });
  assert.equal(result.pedido.estado, 'Pendiente');
  assert.equal(result.pedido.monto_total, 179980);
  assert.equal(result.detalle[0].precio_unitario, 89990);
  assert.equal(result.crmStatus, 'mock');
  assert.equal((await deps.orders.get(1, result.pedido.id_pedido)).detalle.length, 1);
  // La reserva al crear el pedido descuenta el stock en Inventario (modo mock).
  assert.equal((await deps.inventory.get('lego-city-station')).stock, stockAntes - 2);
});

test('createOrder reserva en Inventario HTTP usando el contrato de movimientos', async () => {
  const payload = body();
  payload.items = [{ id_producto: '7', cantidad: 2 }];
  const inventory = {
    async get(id) {
      assert.equal(id, '7');
      return { id: '7', name: 'Set de prueba', code: 'TEST-7', image: '', price: 10, stock: 5 };
    }
  };
  const pedidos = [];
  const detalles = [];
  const orders = createMockOrderRepository({ pedidos, detalles });
  let stockDisponible = 5;
  let requestCapturada;
  const inventoryMovement = createInventoryMovementService({
    INVENTORY_MODE: 'catalog-http',
    INVENTORY_API_URL: 'http://inventario-api:3000',
    INVENTORY_API_TOKEN: 'token-solo-de-prueba'
  }, async (url, init) => {
    requestCapturada = { url, init };
    const requestBody = JSON.parse(init.body);
    const cantidad = requestBody.lineas[0].cantidad;
    stockDisponible -= cantidad;
    return Response.json({
      id_movimiento: 123,
      id_pedido: requestBody.id_pedido,
      estado: 'PENDIENTE',
      detalles: requestBody.lineas
    }, { status: 201 });
  });

  const result = await createOrder({
    body: payload,
    customer,
    key: 'http-reserve-test-1',
    inventory,
    inventoryMovement,
    orders,
    crm: {},
    deferCrm: true
  });

  assert.equal(result.pedido.estado, 'Pendiente');
  assert.equal(requestCapturada.url, 'http://inventario-api:3000/api/v1/movimientos/reserva');
  assert.equal(requestCapturada.init.headers.Authorization, 'Bearer token-solo-de-prueba');
  assert.deepEqual(JSON.parse(requestCapturada.init.body), {
    id_pedido: result.pedido.id_pedido,
    lineas: [{ id_producto: 7, cantidad: 2 }]
  });
  assert.equal(stockDisponible, 3);
});

test('carrito vacío, cantidades inválidas, producto inexistente y stock insuficiente', async () => {
  for (const cantidad of [0, -1, 1.5, '2', null, 10001]) {
    const payload = body();
    payload.items[0].cantidad = cantidad;
    await assert.rejects(createOrder({ ...dependencies(), body: payload }), { status: 400 });
  }
  const emptyCart = { ...body(), items: [] };
  const missingProduct = { ...body(), items: [{ id_producto: 'missing', cantidad: 1 }] };
  const insufficientStock = { ...body(), items: [{ id_producto: 'lego-city-station', cantidad: 6 }] };
  await assert.rejects(createOrder({ ...dependencies(), body: emptyCart }), { status: 400 });
  await assert.rejects(createOrder({ ...dependencies(), body: missingProduct }), { status: 404 });
  await assert.rejects(createOrder({ ...dependencies(), body: insufficientStock }), { status: 409 });
});
test('CRM falla: orden no se pierde; reintentos y concurrencia no duplican pedido', async () => {
  const deps = dependencies();
  deps.crm = {
    mode: 'http',
    send: async () => { throw new Error('offline'); }
  };
  const results = await Promise.all([
    createOrder({ ...deps, body: body() }),
    createOrder({ ...deps, body: body() })
  ]);
  assert.equal(results[0].pedido.id_pedido, results[1].pedido.id_pedido);
  assert.equal(results[0].crmStatus, 'pending');
  assert.equal((await deps.orders.list(1)).length, 1);
  await assert.rejects(createOrder({ ...deps, body: { ...body(), metodo_pago: 'transferencia' } }), { status: 409 });
});
test('producto sin stock e Inventario caído impiden toda escritura', async () => {
  const noStock = async () => ({ id: 'lego-city-station', name: 'Sin stock', stock: 0, price: 100 });
  const unavailable = async () => { throw new Error('Inventario offline'); };
  for (const get of [noStock, unavailable]) {
    const deps = dependencies();
    deps.inventory = { get };
    await assert.rejects(createOrder({ ...deps, body: body() }));
    assert.equal((await deps.orders.list(1)).length, 0);
  }
});

test('stock insuficiente responde STOCK_UNAVAILABLE con detalle por línea', async () => {
  const payload = body();
  payload.items[0].cantidad = 6;
  await assert.rejects(createOrder({ ...dependencies(), body: payload }), (error) => {
    if (error.status !== 409 || error.code !== 'STOCK_UNAVAILABLE') return false;
    assert.ok(Array.isArray(error.details?.lineas));
    assert.equal(error.details.lineas[0].solicitado, 6);
    assert.equal(error.details.lineas[0].disponible, 5);
    return true;
  });
});

test('si la reserva falla por stock, el pedido no queda persistido', async () => {
  const deps = dependencies();
  deps.inventoryMovement = {
    mode: 'mock',
    async reserve() {
      throw new AppError(409, 'STOCK_UNAVAILABLE', 'Sin stock.', {
        lineas: [{ id_producto: 'lego-city-station', solicitado: 2, reservado: 0, disponible: 0 }]
      });
    }
  };
  await assert.rejects(createOrder({ ...deps, body: body() }), { code: 'STOCK_UNAVAILABLE' });
  assert.equal((await deps.orders.list(1)).length, 0);
});

test('si Inventario no responde, el pedido se conserva y el reintento reserva', async () => {
  const deps = dependencies();
  let caido = true;
  deps.inventoryMovement = {
    mode: 'mock',
    async reserve(input) {
      if (caido) throw new AppError(503, 'INVENTORY_UNAVAILABLE', 'Caído.');
      return { status: 'reserved', idPedido: input.idPedido };
    }
  };
  await assert.rejects(createOrder({ ...deps, body: body() }), { status: 503 });
  const pedido = (await deps.orders.list(1))[0];
  assert.ok(pedido, 'el pedido se conserva para reintentar');
  caido = false;
  const replay = await createOrder({ ...deps, body: body() });
  assert.equal(replay.pedido.id_pedido, pedido.id_pedido);
  assert.equal(replay.replay, true);
});

test('un pedido liberado no se descarta y no se vuelve a reservar', async () => {
  const deps = dependencies();
  deps.inventoryMovement = {
    mode: 'mock',
    async reserve() {
      throw new AppError(409, 'ORDER_RESERVATION_RELEASED', 'El pedido fue cancelado; crea un pedido nuevo.');
    }
  };
  await assert.rejects(
    createOrder({ ...deps, body: body() }),
    (error) => error.code === 'ORDER_RESERVATION_RELEASED'
  );
  assert.equal((await deps.orders.list(1)).length, 1);
});
test('CRM HTTP envía datos de cliente, clave idempotente y distingue fallo', async () => {
  let received;
  const env = {
    CRM_MODE: 'http',
    CRM_IDEMPOTENCY_SUPPORTED: 'true',
    CRM_API_URL: 'https://crm.invalid',
    CRM_ORDER_PATH: '/confirmed-contract'
  };
  const adapter = createCrmAdapter(env, async (url, init) => {
    received = init;
    return new Response(null, { status: 204 });
  });
  assert.equal(await adapter.send({ cliente: customer }, 'stable-key'), 'synced');
  assert.equal(JSON.parse(received.body).cliente.id_cliente, 1);
  assert.equal(received.headers['Idempotency-Key'], 'stable-key');
  assert.equal(await createCrmAdapter({ CRM_MODE: 'disabled' }).send({}, 'key'), 'pending');
  assert.throws(() => createCrmAdapter({ ...env, CRM_IDEMPOTENCY_SUPPORTED: 'false' }));
});
test('persistencia falla antes de CRM; no se registra un pedido parcial', async () => {
  const deps = dependencies();
  let sent = false;
  deps.orders.create = async () => { throw new Error('db unavailable'); };
  deps.crm.send = async () => { sent = true; };
  await assert.rejects(createOrder({ ...deps, body: body() }));
  assert.equal(sent, false);
  assert.equal((await deps.orders.list(1)).length, 0);
});

const columns = {
  ecom_pedido: [
    'id_pedido', 'id_cliente', 'fecha_pedido', 'monto_total', 'estado',
    'direccion_entrega', 'comuna_entrega', 'ciudad_entrega', 'telefono_contacto',
    'metodo_pago', 'observaciones'
  ],
  ecom_detalle_pedido: ['id_pedido', 'id_producto', 'cantidad', 'precio_unitario'],
  ecom_pedido_outbox: ['id_pedido', 'id_cliente', 'idempotency_key', 'fingerprint', 'payload', 'status', 'updated_at']
};

function schemaRows() {
  const rows = [];
  for (const [table_name, names] of Object.entries(columns)) {
    for (const column_name of names) {
      let data_type = 'text';
      if (column_name === 'id_producto') data_type = 'integer';
      if (['id_cliente', 'id_pedido'].includes(column_name)) data_type = 'integer';
      rows.push({ table_name, column_name, data_type });
    }
  }
  return rows;
}

test('PostgreSQL simulado: rollback y release ante error de detalle, sin COMMIT', async () => {
  const queries = [];
  let released = false;
  const client = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('information_schema')) {
        return { rows: schemaRows() };
      }
      if (sql.includes('INSERT INTO ecommerce_ventas.ecom_pedido\n')) {
        return { rows: [{ id_pedido: 1 }] };
      }
      if (sql.startsWith('INSERT INTO ecommerce_ventas.ecom_detalle')) {
        throw new Error('detail error');
      }
      return { rows: [] };
    },
    release: () => { released = true; }
  };
  const repository = createPostgresOrderRepository({ connect: async () => client });
  const order = {
    ...body().envio,
    id_cliente: 1,
    monto_total: 1,
    estado: 'Pendiente',
    metodo_pago: 'tarjeta'
  };
  const lines = [{
    id_producto: 1,
    cantidad: 1,
    precio_unitario: 1
  }];
  const event = { key: 'test-key-123', fingerprint: 'hash', payload: {} };
  await assert.rejects(repository.create(order, lines, event));
  assert.ok(queries.some(q => q.sql === 'ROLLBACK'));
  assert.ok(!queries.some(q => q.sql === 'COMMIT'));
  assert.ok(queries.find(q => q.sql.startsWith('INSERT INTO ecommerce_ventas.ecom_detalle')).params);
  assert.equal(released, true);
});
test('PostgreSQL simulado rechaza esquema desconocido y libera conexión sin escribir', async () => {
  let released = false;
  const queries = [];
  const client = {
    query: async sql => {
      queries.push(sql);
      return { rows: [] };
    },
    release: () => { released = true; }
  };
  const repository = createPostgresOrderRepository({ connect: async () => client });
  await assert.rejects(repository.list(1), { code: 'SCHEMA_NOT_READY' });
  assert.equal(released, true);
  assert.equal(queries.length, 1);
});

test('PostgreSQL simulado: markCancelled sólo cierra pedidos Pendiente', async () => {
  const queries = [];
  let released = false;
  const client = {
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('information_schema')) return { rows: schemaRows() };
      if (sql.startsWith('UPDATE ecommerce_ventas.ecom_pedido')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => { released = true; }
  };
  const repository = createPostgresOrderRepository({ connect: async () => client });

  assert.equal(await repository.markCancelled(5), true);
  const update = queries.find(q => q.sql.startsWith('UPDATE ecommerce_ventas.ecom_pedido'));
  assert.ok(update.sql.includes("estado = 'Cancelado'"));
  assert.ok(update.sql.includes("estado = 'Pendiente'"));
  assert.deepEqual(update.params, [5]);
  assert.equal(released, true);
});

test('servicio de historial consulta pedidos y agrega cantidades de detalle', async () => {
  let received;
  const service = createPedidoReadService({
    query: async (sql, params) => {
      received = { sql, params };
      return {
        rows: [{
          id_pedido: '8',
          id_cliente: '4',
          fecha_pedido: '2026-10-12',
          monto_total: '25981.00',
          estado: 'Pendiente',
          total_items: '2'
        }]
      };
    }
  });

  const rows = await service.listByCustomer(4);

  assert.deepEqual(received.params, [4]);
  assert.match(received.sql, /ecommerce_ventas\.ecom_pedido/);
  assert.match(received.sql, /ecommerce_ventas\.ecom_detalle_pedido/);
  assert.deepEqual(rows, [{
    id_pedido: 8,
    id_cliente: 4,
    fecha_pedido: '2026-10-12',
    monto_total: 25981,
    estado: 'Pendiente',
    total_items: 2,
    crm_status: 'not_registered'
  }]);
});

test('servicio de detalle verifica propiedad y normaliza líneas de ecom_detalle_pedido', async () => {
  const queries = [];
  const service = createPedidoReadService({
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM ecommerce_ventas.ecom_pedido')) {
        return {
          rows: [{
            id_pedido: '8',
            id_cliente: '4',
            fecha_pedido: '2026-10-12',
            monto_total: '25981.00',
            estado: 'Pendiente'
          }]
        };
      }
      return {
        rows: [{
          id_detalle_pedido: '12',
          id_pedido: '8',
          id_producto: '71',
          cantidad: '2',
          precio_unitario: '12990.50'
        }]
      };
    }
  });

  const stored = await service.getByCustomerAndOrderId(4, 8);

  assert.deepEqual(queries.map(query => query.params), [[4, 8], [8]]);
  assert.match(queries[1].sql, /ecommerce_ventas\.ecom_detalle_pedido/);
  assert.match(queries[1].sql, /id_detalle_ped AS id_detalle_pedido/);
  assert.equal(stored.pedido.id_cliente, 4);
  assert.deepEqual(stored.detalle, [{
    id_detalle_pedido: 12,
    id_pedido: 8,
    id_producto: 71,
    cantidad: 2,
    precio_unitario: 12990.5
  }]);
});

test('endpoints: sesión real emitida, POST/GET compartidos, acceso ajeno denegado', async t => {
  const deps = dependencies();
  const app = createApp({
    ...deps,
    pedidoReader: {
      mode: 'mock',
      listByCustomer: idCliente => deps.orders.list(idCliente),
      getByCustomerAndOrderId: (idCliente, idPedido) => deps.orders.get(idCliente, idPedido)
    }
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const loginAs = async email => fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123' })
  }).then(response => response.json());
  const login = await loginAs('cliente@lesgo.cl');
  const headers = {
    Authorization: `Bearer ${login.token}`,
    'Content-Type': 'application/json',
    'Idempotency-Key': 'endpoint-test-key'
  };
  assert.equal((await fetch(`${base}/pedidos/cliente/1`)).status, 401);
  assert.equal((await fetch(`${base}/pedidos/cliente/2`, { headers })).status, 403);
  const created = await fetch(`${base}/pedidos`, { method: 'POST', headers, body: JSON.stringify(body()) });
  assert.equal(created.status, 201);
  const data = await created.json();
  assert.equal(data.pedido.estado_dominio, 'Pendiente');
  assert.equal(data.pedido.estado, 'recibida');
  // Con tarjeta el CRM se difiere hasta que el webhook confirme el pago.
  assert.equal(data.crm.status, 'pending');
  assert.equal(data.message, 'Pedido creado en estado Pendiente; queda pendiente de pago.');
  const history = await fetch(`${base}/pedidos/cliente/1`, { headers }).then(response => response.json());
  assert.equal(history.pedidos[0].total_items, 2);
  assert.equal(history.pedidos[0].crm.status, 'pending');
  assert.equal(history.pedidos[0].courier, null);
  assert.equal('has_crm_event' in history.pedidos[0], false);
  const detail = await fetch(`${base}/pedidos/cliente/1/${data.pedido.id_pedido}`, { headers }).then(r => r.json());
  assert.equal(detail.pedido.detalle.length, 1);
  assert.equal(detail.pedido.seguimiento[1].completado, false);
  assert.equal(detail.pedido.logistica, null);
  const another = await loginAs('felipe@lesgo.cl');
  const anotherCustomerResponse = await fetch(`${base}/pedidos/cliente/2/${data.pedido.id_pedido}`, {
    headers: { Authorization: `Bearer ${another.token}` }
  });
  assert.equal(anotherCustomerResponse.status, 404);
  const forgedIdentityResponse = await fetch(`${base}/pedidos`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body(), id_cliente: 2 })
  });
  assert.equal(forgedIdentityResponse.status, 403);
  assert.equal((await fetch(`${base}/productos/missing`)).status, 404);
  const list = await fetch(`${base}/productos?categoria=City&min_precio=80000`).then(r => r.json());
  assert.equal(list.productos.length, 1);
  assert.equal(list.source, 'mock');

});

test('createOrder: deferCrm no envía al CRM y deja el outbox en pending', async () => {
  const deps = dependencies();
  let sent = 0;
  deps.crm = { mode: 'mock', async send() { sent += 1; return 'mock'; } };

  const result = await createOrder({ ...deps, body: body(), deferCrm: true });

  assert.equal(sent, 0);
  assert.equal(result.crmStatus, 'pending');
  assert.equal((await deps.orders.get(1, result.pedido.id_pedido)).event.status, 'pending');
});

test('createOrder: sin deferCrm el CRM se envía al crear el pedido', async () => {
  const deps = dependencies();
  const result = await createOrder({ ...deps, body: body() });
  assert.equal(result.crmStatus, 'mock');
});

test('visualOrder mapea el estado de dominio al estado visible y completa el seguimiento', () => {
  assert.equal(visualOrder({ estado: 'Pendiente' }).estado, 'recibida');
  assert.equal(visualOrder({ estado: 'Pagada' }).estado, 'pagada');
  assert.equal(visualOrder({ estado: 'Pagada' }).estado_dominio, 'Pagada');
  assert.equal(visualOrder({ estado: 'Enviada' }).estado, 'enviada');
  assert.equal(visualOrder({ estado: 'Entregada' }).estado, 'entregada');
  // Los pedidos mock ya traen el estado visual en minúsculas: no se reescribe.
  assert.equal(visualOrder({ estado: 'pagada' }).estado, 'pagada');
  assert.equal(visualOrder({ estado: 'desconocido' }).estado, 'desconocido');
});

test('health informa el modo de Logística', async () => {
  const app = createApp({ logistica: { mode: 'disabled', getByPedido: async () => null, getMany: async () => new Map() } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const health = await (await fetch(`${base}/api/health`)).json();
  await new Promise((resolve) => server.close(resolve));
  assert.equal(health.logistica, 'disabled');
});

test('detalle y lista usan el tracking real y degradan a null sin guía', async (t) => {
  const pedidos = [
    { id_pedido: 42, id_cliente: 1, fecha_pedido: '2026-11-20', monto_total: 1000, estado: 'Pagada', total_items: 1 },
    { id_pedido: 43, id_cliente: 1, fecha_pedido: '2026-11-21', monto_total: 2000, estado: 'Pendiente', total_items: 1 }
  ];
  let pedidosConsultados = [];
  let detalleConsultados = [];

  const envio = {
    courier: 'Chilexpress',
    numero_seguimiento: 'CHX-1',
    estado_envio: 'en_reparto',
    fecha_despacho: '2026-11-22T10:00:00.000Z',
    fecha_entrega_estimada: '2026-11-23',
    fecha_entrega: null,
    eventos: [{ fecha: '2026-11-22T10:00:00.000Z', descripcion: 'En reparto', ubicacion: 'La Serena' }]
  };

  const app = createApp({
    ...dependencies(),
    orders: { mode: 'postgres', list: async () => [], get: async () => null },
    pedidoReader: {
      mode: 'postgres',
      listByCustomer: async () => pedidos,
      getByCustomerAndOrderId: async (idCliente, idPedido) => {
        const pedido = pedidos.find((p) => p.id_pedido === idPedido);
        return pedido ? { pedido, detalle: [] } : null;
      }
    },
    logistica: {
      mode: 'http',
      getMany: async (ids) => { pedidosConsultados = ids; return new Map(ids.map((id) => [id, id === 42 ? envio : null])); },
      getByPedido: async (id) => { detalleConsultados.push(id); return id === 42 ? envio : null; }
    }
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;

  const login = await (await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'cliente@lesgo.cl', password: 'password123' })
  })).json();
  const headers = { Authorization: `Bearer ${login.token}` };

  const lista = await (await fetch(`${base}/pedidos/cliente/1`, { headers })).json();
  assert.deepEqual(pedidosConsultados, [42], 'no consulta pedidos Pendiente');
  assert.equal(lista.pedidos.find((p) => p.id_pedido === 42).numero_seguimiento, 'CHX-1');
  assert.equal(lista.pedidos.find((p) => p.id_pedido === 43).numero_seguimiento, null);

  const detalle = await (await fetch(`${base}/pedidos/cliente/1/42`, { headers })).json();
  assert.equal(detalle.pedido.logistica.numero_seguimiento, 'CHX-1');
  assert.equal(detalle.pedido.logistica.eventos.length, 1);

  const sinGuia = await (await fetch(`${base}/pedidos/cliente/1/43`, { headers })).json();
  assert.equal(sinGuia.pedido.logistica, null);
  assert.equal(sinGuia.pedido.numero_seguimiento, null);
  assert.equal(sinGuia.pedido.seguimiento.find((p) => p.clave === 'enviada').completado, false);
  // El detalle de un Pendiente tampoco genera consulta a Logística.
  assert.deepEqual(detalleConsultados, [42]);
});

test('si Logística falla, el tracking real del detalle responde 200 con logistica null', async (t) => {
  const pedidos = [
    { id_pedido: 42, id_cliente: 1, fecha_pedido: '2026-11-20', monto_total: 1000, estado: 'Enviada', total_items: 1 }
  ];

  const app = createApp({
    ...dependencies(),
    orders: { mode: 'postgres', list: async () => [], get: async () => null },
    pedidoReader: {
      mode: 'postgres',
      listByCustomer: async () => pedidos,
      getByCustomerAndOrderId: async (idCliente, idPedido) => {
        const pedido = pedidos.find((p) => p.id_pedido === idPedido);
        return pedido ? { pedido, detalle: [] } : null;
      }
    },
    logistica: {
      mode: 'http',
      getMany: async (ids) => new Map(ids.map((id) => [id, null])),
      getByPedido: async () => null
    }
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;

  const login = await (await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'cliente@lesgo.cl', password: 'password123' })
  })).json();
  const headers = { Authorization: `Bearer ${login.token}` };

  const detalleResponse = await fetch(`${base}/pedidos/cliente/1/42`, { headers });
  assert.equal(detalleResponse.status, 200, 'Logística caído nunca es error 5xx');
  const detalle = await detalleResponse.json();
  assert.equal(detalle.pedido.logistica, null);
  assert.equal(detalle.pedido.courier, null);
  assert.equal(detalle.pedido.numero_seguimiento, null);
  // Sin fecha de despacho conocida no se inventa: el paso queda sin fecha.
  assert.equal(detalle.pedido.seguimiento.find((p) => p.clave === 'enviada').fecha, null);

  const listaResponse = await fetch(`${base}/pedidos/cliente/1`, { headers });
  assert.equal(listaResponse.status, 200);
  const lista = await listaResponse.json();
  assert.equal(lista.pedidos[0].courier, null);
  assert.equal(lista.pedidos[0].numero_seguimiento, null);
});

test('markCancelled: cierra un pedido Pendiente y no retrocede uno ya Pagado', async () => {
  const deps = dependencies();
  const pedido = await createOrder({ ...deps, body: body() });

  const cancelling = await deps.orders.markCancelled(pedido.pedido.id_pedido);
  assert.equal(cancelling, true);
  assert.equal((await deps.orders.get(1, pedido.pedido.id_pedido)).pedido.estado, 'Cancelado');

  // Un pedido ya pagado no puede cancelarse.
  const paid = await createOrder({ ...deps, body: body(), key: 'otra-clave-456' });
  await deps.orders.markPaid(paid.pedido.id_pedido);
  assert.equal(await deps.orders.markCancelled(paid.pedido.id_pedido), false);
  assert.equal((await deps.orders.get(1, paid.pedido.id_pedido)).pedido.estado, 'Pagada');
});
