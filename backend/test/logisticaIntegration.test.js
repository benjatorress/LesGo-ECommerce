// backend/test/logisticaIntegration.test.js
//
// Integración Ventas -> Logística: exposición de pedidos pagados.
// Contrato: docs del plan 2026-12-10 (listado + detalle bajo
// /api/integracion/logistica con token de servicio).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import {
  createLogisticaOrdersReader,
  mapPedido
} from '../services/logisticaOrdersService.js';

const API_KEY = 'clave-servicio-logistica-0123456789abcdef';

const pedidoDeEjemplo = () => ({
  id_pedido: 10294,
  estado: 'pagada',
  fecha_pedido: '2026-12-09',
  pagado_en: '2026-12-09T15:30:00.000Z',
  monto_total: 120000,
  metodo_pago: 'tarjeta',
  observaciones: '',
  cliente: { id_cliente: 15, nombre: 'Martín Almeyda', rut: '17.291.844-3', telefono: '+56912345678' },
  direccion_entrega: {
    calle: 'Av. Cuatro Esquinas 1420, Depto 402, Torre B',
    numero: null,
    depto: null,
    referencia: null,
    comuna: 'La Serena',
    region: 'Coquimbo'
  },
  envio_seleccionado: { transportista_id: null, servicio_id: null },
  productos: [
    { id_producto: 112, sku: '10294-1', nombre: 'Titanic', cantidad: 1, precio_unitario: 120000 }
  ]
});

// Lector falso: captura los parámetros que el controlador le pasa.
const lectorFalso = (overrides = {}) => {
  const state = { listas: [], detalle: [] };
  const reader = {
    mode: 'postgres',
    async listPaid(query) {
      state.listas.push(query);
      const pedido = pedidoDeEjemplo();
      if (query.conProductos === false) {
        delete pedido.productos;
      }
      return { total: 1, pedidos: [pedido] };
    },
    async getById(idPedido) {
      state.detalle.push(idPedido);
      return idPedido === 10294 ? pedidoDeEjemplo() : null;
    },
    ...overrides
  };
  return { reader, state };
};

const servidor = async (t, { reader, apiKey = API_KEY } = {}) => {
  const app = createApp({ logisticaOrders: reader, logisticaIntegrationApiKey: apiKey });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/integracion/logistica`;
};

const get = (url, headers = {}) => fetch(url, { headers });

test('401 sin token y 401 con token incorrecto', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const sinToken = await get(`${base}/pedidos`);
  assert.equal(sinToken.status, 401);
  assert.equal((await sinToken.json()).code, 'UNAUTHENTICATED');

  const tokenIncorrecto = await get(`${base}/pedidos`, { Authorization: `Bearer ${API_KEY}-otro` });
  assert.equal(tokenIncorrecto.status, 401);
  assert.equal((await tokenIncorrecto.json()).code, 'UNAUTHENTICATED');
});

test('503 cerrado si la clave de integración no está configurada', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader, apiKey: '' });

  const response = await get(`${base}/pedidos`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'INTEGRATION_NOT_CONFIGURED');
});

test('acepta X-Api-Key además de Authorization Bearer', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const response = await get(`${base}/pedidos`, { 'X-Api-Key': API_KEY });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
});

test('200 con token: forma exacta del contrato del listado', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const body = await get(`${base}/pedidos`, { Authorization: `Bearer ${API_KEY}` }).then((r) => r.json());

  assert.deepEqual(Object.keys(body).sort(), ['limit', 'offset', 'pedidos', 'success', 'total']);
  assert.equal(body.success, true);
  assert.equal(body.total, 1);
  assert.equal(body.limit, 50);
  assert.equal(body.offset, 0);

  const pedido = body.pedidos[0];
  assert.deepEqual(Object.keys(pedido).sort(), [
    'cliente', 'direccion_entrega', 'envio_seleccionado', 'estado', 'fecha_pedido',
    'id_pedido', 'metodo_pago', 'monto_total', 'observaciones', 'pagado_en', 'productos'
  ]);
  assert.deepEqual(Object.keys(pedido.cliente).sort(), ['id_cliente', 'nombre', 'rut', 'telefono']);
  assert.deepEqual(Object.keys(pedido.direccion_entrega).sort(), [
    'calle', 'comuna', 'depto', 'numero', 'referencia', 'region'
  ]);
  assert.deepEqual(Object.keys(pedido.envio_seleccionado).sort(), ['servicio_id', 'transportista_id']);
  assert.deepEqual(Object.keys(pedido.productos[0]).sort(), [
    'cantidad', 'id_producto', 'nombre', 'precio_unitario', 'sku'
  ]);
  // D1=A y D2=A: sin transportista y con dirección en texto libre.
  assert.equal(pedido.envio_seleccionado.transportista_id, null);
  assert.equal(pedido.envio_seleccionado.servicio_id, null);
  assert.equal(pedido.direccion_entrega.numero, null);
  assert.equal(pedido.direccion_entrega.region, 'Coquimbo');
});

test('el listado reenvía filtros y paginación al lector con sus defaults', async (t) => {
  const { reader, state } = lectorFalso();
  const base = await servidor(t, { reader });
  const headers = { Authorization: `Bearer ${API_KEY}` };

  await get(`${base}/pedidos`, headers);
  assert.deepEqual(state.listas[0], { desde: null, hasta: null, limit: 50, offset: 0, conProductos: true });

  await get(`${base}/pedidos?desde=2026-12-01T00:00:00Z&hasta=2026-12-09T00:00:00Z&limit=10&offset=20&productos=false`, headers);
  assert.deepEqual(state.listas[1], {
    desde: '2026-12-01T00:00:00.000Z',
    hasta: '2026-12-09T00:00:00.000Z',
    limit: 10,
    offset: 20,
    conProductos: false
  });
});

test('productos=false entrega pedidos sin el bloque productos', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });

  const body = await get(`${base}/pedidos?productos=false`, { Authorization: `Bearer ${API_KEY}` }).then((r) => r.json());
  assert.equal('productos' in body.pedidos[0], false);
});

test('400 con parámetros inválidos', async (t) => {
  const { reader, state } = lectorFalso();
  const base = await servidor(t, { reader });
  const headers = { Authorization: `Bearer ${API_KEY}` };
  const invalidas = [
    'limit=0', 'limit=201', 'limit=abc', 'offset=-1', 'offset=x',
    'desde=ayer', 'hasta=2026-13-45', 'estado=enviada', 'productos=si'
  ];

  for (const query of invalidas) {
    const response = await get(`${base}/pedidos?${query}`, headers);
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).code, 'INVALID_QUERY', query);
  }
  assert.equal(state.listas.length, 0, 'un parámetro inválido no llega al lector');
});

test('404 en detalle inexistente y 400 con id inválido', async (t) => {
  const { reader } = lectorFalso();
  const base = await servidor(t, { reader });
  const headers = { Authorization: `Bearer ${API_KEY}` };

  const noExiste = await get(`${base}/pedidos/999999`, headers);
  assert.equal(noExiste.status, 404);
  assert.equal((await noExiste.json()).code, 'ORDER_NOT_FOUND');

  for (const id of ['abc', '0', '-1', '1.5']) {
    const response = await get(`${base}/pedidos/${id}`, headers);
    assert.equal(response.status, 400, id);
    assert.equal((await response.json()).code, 'INVALID_ORDER_ID', id);
  }
});

test('el detalle responde con la misma forma que un elemento del listado', async (t) => {
  const { reader, state } = lectorFalso();
  const base = await servidor(t, { reader });

  const body = await get(`${base}/pedidos/10294`, { Authorization: `Bearer ${API_KEY}` }).then((r) => r.json());
  assert.equal(body.success, true);
  assert.deepEqual(Object.keys(body).sort(), ['pedido', 'success']);
  assert.deepEqual(body.pedido, pedidoDeEjemplo());
  assert.deepEqual(state.detalle, [10294]);
});

test('detalle de un pedido no pagado: 200 con su estado y pagado_en null', async (t) => {
  const pendiente = { ...pedidoDeEjemplo(), id_pedido: 18, estado: 'pendiente', pagado_en: null };
  const { reader } = lectorFalso({
    getById: async (idPedido) => (idPedido === 18 ? pendiente : null)
  });
  const base = await servidor(t, { reader });

  const response = await get(`${base}/pedidos/18`, { Authorization: `Bearer ${API_KEY}` });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.pedido.estado, 'pendiente');
  assert.equal(body.pedido.pagado_en, null);
});

test('un fallo del lector responde 503 ORDERS_UNAVAILABLE', async (t) => {
  const { reader } = lectorFalso({
    listPaid: async () => { throw new Error('sin conexion'); },
    getById: async () => { throw new Error('sin conexion'); }
  });
  const base = await servidor(t, { reader });
  const headers = { Authorization: `Bearer ${API_KEY}` };

  const lista = await get(`${base}/pedidos`, headers);
  assert.equal(lista.status, 503);
  assert.equal((await lista.json()).code, 'ORDERS_UNAVAILABLE');

  const detalle = await get(`${base}/pedidos/10294`, headers);
  assert.equal(detalle.status, 503);
  assert.equal((await detalle.json()).code, 'ORDERS_UNAVAILABLE');
});

test('health informa el modo del lector de pedidos de Logística', async (t) => {
  const { reader } = lectorFalso();
  const app = createApp({ logisticaOrders: reader, logisticaIntegrationApiKey: API_KEY });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const health = await fetch(`http://127.0.0.1:${server.address().port}/api/health`).then((r) => r.json());
  assert.equal(health.logisticaOrders, 'postgres');
});

// --- Servicio (modo postgres) contra un pool falso --------------------------

const poolFalso = (handler) => {
  const queries = [];
  return {
    queries,
    pool: {
      query: async (sql, params) => {
        const text = sql.trim();
        queries.push({ sql: text, params });
        return handler(text, params);
      }
    }
  };
};

const filaPedido = () => ({
  id_pedido: 16,
  id_cliente: 1,
  fecha_pedido: new Date('2026-11-15T00:00:00Z'),
  monto_total: '80000.00',
  estado: 'Pagada',
  direccion_entrega: 'Av. Falsa 123',
  comuna_entrega: 'La Serena',
  ciudad_entrega: 'La Serena',
  telefono_contacto: '+56987654321',
  metodo_pago: 'transferencia',
  observaciones: 'Llamar antes',
  pagado_en: new Date('2026-11-15T01:10:55.633Z'),
  cliente_nombre: 'Ana Ejemplo',
  cliente_rut: '12.345.678-5',
  cliente_telefono: '+56911111111',
  outbox_payload: null
});

const filaDetalle = () => ({
  id_pedido: 16,
  id_producto: 112,
  cantidad: 2,
  precio_unitario: '40000.00',
  sku: '60380-1',
  nombre_set: 'Downtown'
});

test('listPaid filtra por lower(estado)=pagada, pagina y trae productos sin N+1', async () => {
  const state = poolFalso((sql) => {
    if (sql.includes('count(*)')) return { rows: [{ total: 7 }] };
    if (sql.includes('ecom_detalle_pedido')) return { rows: [filaDetalle()] };
    return { rows: [filaPedido()] };
  });
  const reader = createLogisticaOrdersReader({ LOGISTICA_ORDERS_MODE: 'postgres' }, { pool: state.pool });

  const result = await reader.listPaid({ desde: '2026-12-01T00:00:00.000Z', hasta: null, limit: 50, offset: 10, conProductos: true });

  const [principal, conteo, productos] = state.queries;
  assert.ok(principal.sql.includes("lower(p.estado) = 'pagada'"), 'el filtro usa lower(estado)');
  assert.ok(!principal.sql.includes("p.estado = 'Pagada'"), 'no filtra por la variante con mayúscula');
  assert.ok(principal.sql.includes('LEFT JOIN LATERAL'), 'pagado_en sale de ecom_pago');
  assert.deepEqual(principal.params, ['2026-12-01T00:00:00.000Z', null, 50, 10]);
  assert.ok(principal.sql.includes('LIMIT $3 OFFSET $4'));

  assert.ok(conteo.sql.includes('count(*)'));
  assert.deepEqual(conteo.params, ['2026-12-01T00:00:00.000Z', null]);

  assert.ok(productos.sql.includes('ANY($1::int[])'), 'un solo query para todos los pedidos');
  assert.ok(productos.sql.includes('inventario.inv_producto'));
  assert.deepEqual(productos.params, [[16]]);

  assert.equal(result.total, 7);
  assert.equal(result.pedidos.length, 1);
  assert.equal(result.pedidos[0].monto_total, 80000);
  assert.equal(result.pedidos[0].estado, 'pagada');
  assert.equal(result.pedidos[0].fecha_pedido, '2026-11-15');
  assert.equal(result.pedidos[0].pagado_en, '2026-11-15T01:10:55.633Z');
  assert.equal(result.pedidos[0].direccion_entrega.region, 'Coquimbo');
  assert.deepEqual(result.pedidos[0].productos, [
    { id_producto: 112, sku: '60380-1', nombre: 'Downtown', cantidad: 2, precio_unitario: 40000 }
  ]);
});

test('sin productos=false no se consulta el detalle', async () => {
  const state = poolFalso((sql) => {
    if (sql.includes('count(*)')) return { rows: [{ total: 1 }] };
    return { rows: [filaPedido()] };
  });
  const reader = createLogisticaOrdersReader({ LOGISTICA_ORDERS_MODE: 'postgres' }, { pool: state.pool });

  const result = await reader.listPaid({ desde: null, hasta: null, limit: 50, offset: 0, conProductos: false });

  assert.equal(state.queries.length, 2, 'solo pedido y conteo');
  assert.equal('productos' in result.pedidos[0], false);
});

test('getById no filtra por estado y devuelve null si no existe', async () => {
  const state = poolFalso((sql) => {
    if (sql.includes('ecom_detalle_pedido')) return { rows: [] };
    return { rows: [filaPedido()] };
  });
  const reader = createLogisticaOrdersReader({ LOGISTICA_ORDERS_MODE: 'postgres' }, { pool: state.pool });

  assert.equal((await reader.getById(16)).estado, 'pagada');
  assert.ok(
    !state.queries[0].sql.includes('lower(p.estado)'),
    'el detalle no filtra por estado: sirve para conciliar cualquier pedido'
  );

  const vacio = poolFalso(() => ({ rows: [] }));
  const sinPedidos = createLogisticaOrdersReader({ LOGISTICA_ORDERS_MODE: 'postgres' }, { pool: vacio.pool });
  assert.equal(await sinPedidos.getById(999), null);
});

test('LOGISTICA_ORDERS_MODE inválido falla al construir', () => {
  assert.throws(
    () => createLogisticaOrdersReader({ LOGISTICA_ORDERS_MODE: 'redis' }),
    /LOGISTICA_ORDERS_MODE/
  );
});

test('modo mock entrega pedidos en memoria sin tocar la BD', async () => {
  const reader = createLogisticaOrdersReader({ LOGISTICA_ORDERS_MODE: 'mock' }, {
    pool: { query: async () => { throw new Error('no debe consultarse'); } }
  });
  assert.equal(reader.mode, 'mock');
  const { pedidos, total } = await reader.listPaid({ desde: null, hasta: null, limit: 50, offset: 0, conProductos: true });
  assert.ok(total >= 1);
  assert.ok(pedidos.every((p) => p.estado === 'pagada'));
  assert.ok(pedidos[0].productos.length >= 1);
  assert.ok(await reader.getById(pedidos[0].id_pedido));
  assert.equal(await reader.getById(999999), null);
});

// --- Mapper -----------------------------------------------------------------

test('mapPedido deriva la región, normaliza tipos y usa fallbacks del outbox', () => {
  const row = {
    ...filaPedido(),
    estado: 'Pagada',
    cliente_nombre: null,
    cliente_rut: null,
    cliente_telefono: null,
    outbox_payload: {
      cliente: { nombre: 'Del outbox', rut: '99.999.999-9' },
      productos: [{ id_producto: 112, nombre: 'Downtown (outbox)', codigo: '60380-1-OUT' }]
    }
  };

  const pedido = mapPedido(row, [{ id_pedido: 16, id_producto: 112, cantidad: 1, precio_unitario: 1000, sku: null, nombre_set: null }]);

  assert.equal(pedido.estado, 'pagada');
  assert.equal(pedido.monto_total, 80000);
  // Fallback: sin master.cliente se usa el snapshot del outbox y el teléfono del pedido.
  assert.equal(pedido.cliente.nombre, 'Del outbox');
  assert.equal(pedido.cliente.rut, '99.999.999-9');
  assert.equal(pedido.cliente.telefono, '+56987654321');
  // Fallback de producto cuando falta el join con inventario.inv_producto.
  assert.equal(pedido.productos[0].sku, '60380-1-OUT');
  assert.equal(pedido.productos[0].nombre, 'Downtown (outbox)');
  assert.equal(pedido.direccion_entrega.calle, 'Av. Falsa 123');
  assert.equal(pedido.direccion_entrega.comuna, 'La Serena');
});

test('mapPedido deja region null con una comuna desconocida y fecha sin hora', () => {
  const pedido = mapPedido({ ...filaPedido(), comuna_entrega: 'Comuna Inexistente', fecha_pedido: '2026-11-15' }, []);
  assert.equal(pedido.direccion_entrega.region, null);
  assert.equal(pedido.fecha_pedido, '2026-11-15');
  assert.equal(pedido.pagado_en, '2026-11-15T01:10:55.633Z');

  const sinPago = mapPedido({ ...filaPedido(), pagado_en: null }, []);
  assert.equal(sinPago.pagado_en, null);
});
