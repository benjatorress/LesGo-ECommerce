// backend/test/transferAutoConfirm.test.js
//
// Alta de pedidos con pago por transferencia: por simpleza, el pedido queda
// directamente en estado `Pagada`, se registra el pago (`transfer-<id>`) y se
// emite `cobro.confirmado` en el mismo request. El alta con tarjeta no cambia.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder } from '../services/orderService.js';
import { createMockOrderRepository } from '../repositories/orderRepository.js';
import { createInventoryService } from '../services/inventoryService.js';
import { createInventoryMovementService } from '../services/inventoryMovementService.js';
import { createCrmAdapter } from '../services/crmService.js';
import { PRODUCTOS } from '../data/productosData.js';

// El servicio de inventario mock comparte el stock global entre tests.
const stockOriginal = new Map(PRODUCTOS.map((p) => [p.id, p.stock]));
afterEach(() => {
  for (const producto of PRODUCTOS) {
    producto.stock = stockOriginal.get(producto.id);
  }
});

const customer = {
  id_cliente: 1,
  nombre: 'Cliente prueba',
  email: 'test@example.invalid',
  rut: '12.345.678-5'
};

const body = (metodo_pago = 'transferencia') => ({
  items: [{ id_producto: 'lego-city-station', cantidad: 2 }],
  envio: {
    direccion_entrega: 'Calle 1',
    comuna_entrega: 'Antofagasta',
    ciudad_entrega: 'Antofagasta',
    telefono_contacto: '+56 9 1234 5678',
    rut: '12.345.678-5'
  },
  metodo_pago
});

const dependencies = () => ({
  customer,
  key: 'transfer-auto-key-123',
  inventory: createInventoryService({ INVENTORY_MODE: 'mock' }),
  inventoryMovement: createInventoryMovementService({ INVENTORY_MOVEMENT_MODE: 'mock' }),
  orders: createMockOrderRepository({ pedidos: [], detalles: [] }),
  crm: createCrmAdapter({ CRM_MODE: 'mock' })
});

const finanzasEspia = (impl) => {
  const state = { llamadas: [] };
  return {
    state,
    client: {
      mode: 'http',
      async enviarCobroConfirmado(datos) {
        state.llamadas.push(datos);
        return impl ? impl(datos) : { status: 201, ok: true };
      }
    }
  };
};

test('transferencia: el pedido queda Pagada en el alta y emite cobro.confirmado', async () => {
  const deps = dependencies();
  const { state, client: finanzas } = finanzasEspia();

  const result = await createOrder({ ...deps, finanzas, body: body('transferencia') });

  assert.equal(result.pedido.estado, 'Pagada');
  assert.match(result.pedido.pagado_en, /Z$/);

  // Se registró el pago idempotente de transferencia y se refleja en el pedido.
  const stored = await deps.orders.get(customer.id_cliente, result.pedido.id_pedido);
  assert.equal(stored.pedido.estado, 'Pagada');
  assert.equal(stored.pedido.pagado_en, result.pedido.pagado_en);

  // El evento lleva el contrato que espera Finanzas.
  assert.equal(state.llamadas.length, 1);
  assert.deepEqual(state.llamadas[0], {
    id_venta: result.pedido.id_pedido,
    id_pedido: result.pedido.id_pedido,
    id_cliente: 1,
    id_pago: `transfer-${result.pedido.id_pedido}`,
    monto_total: 179980,
    metodo_pago: 'transferencia',
    estado_pago: 'pagada',
    fecha_confirmacion: result.pedido.pagado_en,
    referencia_transaccion: `transfer-${result.pedido.id_pedido}`
  });
});

test('tarjeta: el pedido sigue Pendiente y no emite evento en el alta', async () => {
  const deps = dependencies();
  const { state, client: finanzas } = finanzasEspia();

  const result = await createOrder({ ...deps, finanzas, body: body('tarjeta') });

  assert.equal(result.pedido.estado, 'Pendiente');
  assert.equal(state.llamadas.length, 0);
});

test('transferencia: replay idempotente no reemite el evento', async () => {
  const deps = dependencies();
  const { state, client: finanzas } = finanzasEspia();

  const primera = await createOrder({ ...deps, finanzas, body: body('transferencia') });
  const replay = await createOrder({ ...deps, finanzas, body: body('transferencia') });

  assert.equal(replay.replay, true);
  assert.equal(replay.pedido.id_pedido, primera.pedido.id_pedido);
  assert.equal(replay.pedido.estado, 'Pagada');
  assert.equal(state.llamadas.length, 1);
});

test('transferencia: si Finanzas falla, el pedido queda Pagada y no rompe el alta', async () => {
  const deps = dependencies();
  const { state, client: finanzas } = finanzasEspia(() => {
    throw new Error('Finanzas caída');
  });

  const result = await createOrder({ ...deps, finanzas, body: body('transferencia') });

  assert.equal(result.pedido.estado, 'Pagada');
  assert.equal(state.llamadas.length, 1);
});

test('transferencia: con Finanzas disabled el alta sigue funcionando', async () => {
  const deps = dependencies();
  const finanzas = {
    mode: 'disabled',
    async enviarCobroConfirmado() {
      throw new Error('no debería llamarse');
    }
  };

  const result = await createOrder({ ...deps, finanzas, body: body('transferencia') });

  assert.equal(result.pedido.estado, 'Pagada');
});
