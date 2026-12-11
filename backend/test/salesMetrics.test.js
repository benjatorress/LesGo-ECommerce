import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { createMockOrderRepository } from '../repositories/orderRepository.js';
import { createPostgresOrderRepository } from '../repositories/postgresOrderRepository.js';

test('las métricas mock suman ventas de hoy y cuentan pedidos cerrados', async () => {
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Santiago'
  }).format(new Date());
  const repository = createMockOrderRepository({
    pedidos: [
      { id_pedido: 1, fecha_pedido: today, monto_total: 25000, estado: 'Pagada' },
      { id_pedido: 2, fecha_pedido: today, monto_total: 7000, estado: 'Pendiente' },
      { id_pedido: 3, fecha_pedido: '2000-01-01', monto_total: 12000, estado: 'Entregada' }
    ],
    detalles: []
  });

  assert.deepEqual(await repository.getSalesMetrics(), {
    salesToday: 25000,
    closedOrders: 2
  });
});

test('las métricas PostgreSQL consultan pedidos cerrados usando la fecha de Chile', async () => {
  const requiredColumns = {
    ecom_pedido: [
      'id_pedido', 'id_cliente', 'fecha_pedido', 'monto_total', 'estado',
      'direccion_entrega', 'comuna_entrega', 'ciudad_entrega', 'telefono_contacto',
      'metodo_pago', 'observaciones'
    ],
    ecom_detalle_pedido: ['id_pedido', 'id_producto', 'cantidad', 'precio_unitario'],
    ecom_pedido_outbox: [
      'id_pedido', 'id_cliente', 'idempotency_key', 'fingerprint', 'payload', 'status', 'updated_at'
    ]
  };
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('information_schema.columns')) {
        return {
          rows: Object.entries(requiredColumns).flatMap(([table_name, columns]) =>
            columns.map(column_name => ({
              table_name,
              column_name,
              data_type: column_name === 'id_producto' || column_name.startsWith('id_') ? 'integer' : 'text'
            }))
          )
        };
      }
      return { rows: [{ salesToday: 45100, closedOrders: 3 }] };
    },
    release() {}
  };
  const repository = createPostgresOrderRepository({
    async connect() {
      return client;
    }
  });

  assert.deepEqual(await repository.getSalesMetrics(), {
    salesToday: 45100,
    closedOrders: 3
  });
  assert.match(queries[1], /America\/Santiago/);
  assert.match(queries[1], /'pagada', 'enviada', 'entregada'/);
});

test('el endpoint de métricas valida el token RRHH y lo usa para consultar CRM', async t => {
  const calls = [];
  const app = createApp({
    orders: {
      async getSalesMetrics() {
        return { salesToday: 99000, closedOrders: 4 };
      }
    },
    rrhhAuth: {
      async validateSession(token) {
        calls.push({ type: 'rrhh', token });
        return { employeeId: 42 };
      }
    },
    crmMetrics: {
      async countClientsServed(employeeId, token) {
        calls.push({ type: 'crm', employeeId, token });
        return 2;
      }
    }
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const unauthorized = await fetch(`${base}/api/ventas/metricas`);
  assert.equal(unauthorized.status, 401);

  const response = await fetch(`${base}/api/ventas/metricas`, {
    headers: { Authorization: 'Bearer jwt-rrhh' }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json().then(({ success, salesToday, closedOrders, clientsAttended, errors }) => ({
    success,
    salesToday,
    closedOrders,
    clientsAttended,
    errors
  })), {
    success: true,
    salesToday: 99000,
    closedOrders: 4,
    clientsAttended: 2,
    errors: { ecommerce: null, crm: null }
  });
  assert.deepEqual(calls, [
    { type: 'rrhh', token: 'jwt-rrhh' },
    { type: 'crm', employeeId: 42, token: 'jwt-rrhh' }
  ]);
});

test('el fallo de CRM no oculta las métricas que sí entregó e-Commerce', async t => {
  const app = createApp({
    orders: {
      async getSalesMetrics() {
        return { salesToday: 99000, closedOrders: 4 };
      }
    },
    rrhhAuth: {
      async validateSession() {
        return { employeeId: 42 };
      }
    },
    crmMetrics: {
      async countClientsServed() {
        throw new Error('CRM no disponible.');
      }
    }
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ventas/metricas`, {
    headers: { Authorization: 'Bearer jwt-rrhh' }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json().then(({ salesToday, closedOrders, clientsAttended, errors }) => ({
    salesToday,
    closedOrders,
    clientsAttended,
    errors
  })), {
    salesToday: 99000,
    closedOrders: 4,
    clientsAttended: null,
    errors: { ecommerce: null, crm: 'CRM no disponible.' }
  });
});
