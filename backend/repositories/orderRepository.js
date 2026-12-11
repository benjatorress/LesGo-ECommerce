import { PEDIDOS, DETALLE_PEDIDO } from '../data/pedidosData.js';
import { AppError } from '../lib/errors.js';

export function createMockOrderRepository({ pedidos = PEDIDOS, detalles = DETALLE_PEDIDO } = {}) {
  const outbox = new Map();
  const closedOrderStates = new Set(['pagada', 'enviada', 'entregada']);
  return {
    mode: 'mock',
    async findByKey(customerId, key) {
      return outbox.get(`${customerId}:${key}`) || null;
    },
    async create(order, lines, event) {
      const existing = outbox.get(`${order.id_cliente}:${event.key}`);
      if (existing) {
        return { ...existing, replay: true };
      }
      const id = Math.max(0, ...pedidos.map(p => p.id_pedido)) + 1;
      const saved = {
        ...order,
        id_pedido: id,
        fecha_pedido: new Date().toISOString().slice(0, 10)
      };
      let detailId = Math.max(0, ...detalles.map(d => d.id_detalle_pedido || 0));
      const rows = lines.map(line => ({
        ...line,
        id_pedido: id,
        id_detalle_pedido: ++detailId
      }));
      pedidos.push(saved);
      detalles.push(...rows);
      const result = { pedido: saved, detalle: rows, event: { ...event, status: 'pending' } };
      outbox.set(`${order.id_cliente}:${event.key}`, result);
      return result;
    },
    async list(customerId) {
      const quantitiesByOrder = new Map();
      for (const line of detalles) {
        const previousQuantity = quantitiesByOrder.get(line.id_pedido) || 0;
        quantitiesByOrder.set(line.id_pedido, previousQuantity + line.cantidad);
      }
      const eventsByOrder = new Map(
        [...outbox.values()].map(result => [result.pedido.id_pedido, result.event])
      );
      return pedidos.filter(p => p.id_cliente === customerId).map(pedido => ({
        ...pedido,
        total_items: quantitiesByOrder.get(pedido.id_pedido) || 0,
        crm_status: eventsByOrder.get(pedido.id_pedido)?.status ?? 'not_registered',
        has_crm_event: eventsByOrder.has(pedido.id_pedido)
      }));
    },
    async get(customerId, orderId) {
      const pedido = pedidos.find(p => p.id_cliente === customerId && p.id_pedido === orderId);
      if (!pedido) {
        return null;
      }
      const event = [...outbox.values()].find(e => e.pedido.id_pedido === orderId)?.event;
      return {
        pedido: { ...pedido },
        detalle: detalles.filter(d => d.id_pedido === orderId),
        event
      };
    },
    async getSalesMetrics() {
      const today = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'America/Santiago'
      }).format(new Date());
      const closedOrders = pedidos.filter(order => closedOrderStates.has(String(order.estado).toLowerCase()));
      const salesToday = closedOrders
        .filter(order => String(order.fecha_pedido).slice(0, 10) === today)
        .reduce((total, order) => total + Number(order.monto_total || 0), 0);

      return { salesToday, closedOrders: closedOrders.length };
    },
    async markPaid(orderId) {
      const pedido = pedidos.find(p => p.id_pedido === orderId);
      if (!pedido) {
        return false;
      }
      if (pedido.estado === 'Pagada') {
        return true;
      }
      if (pedido.estado !== 'Pendiente') {
        return false;
      }
      pedido.estado = 'Pagada';
      return true;
    },
    /**
     * Confirma un pago por transferencia: es el único disparador que transiciona
     * `Pendiente` -> `Pagada` fuera de Stripe. Devuelve un resultado discriminado
     * para que el controlador traduzca cada caso a un status HTTP.
     */
    async confirmTransfer(orderId, { fecha } = {}) {
      const pedido = pedidos.find(p => p.id_pedido === Number(orderId));
      if (!pedido) {
        return { resultado: 'not_found' };
      }
      if (String(pedido.metodo_pago ?? '').trim().toLowerCase() !== 'transferencia') {
        return { resultado: 'metodo_no_soportado', pedido: { ...pedido } };
      }
      const estado = String(pedido.estado ?? '').trim().toLowerCase();
      if (estado === 'pagada') {
        return {
          resultado: 'ya_confirmado',
          pedido: { ...pedido },
          pagadoEn: pedido.pagado_en ?? null
        };
      }
      if (estado !== 'pendiente') {
        return { resultado: 'estado_no_pagable', pedido: { ...pedido } };
      }
      const pagadoEn = fecha ?? new Date().toISOString();
      pedido.estado = 'Pagada';
      pedido.pagado_en = pagadoEn;
      return { resultado: 'confirmado', pedido: { ...pedido }, pagadoEn };
    },
    async markCrm(orderId, status) {
      const result = [...outbox.values()].find(e => e.pedido.id_pedido === orderId);
      if (result) {
        result.event.status = status;
      }
    },
    async markCancelled(orderId) {
      const pedido = pedidos.find(p => p.id_pedido === orderId);
      if (!pedido || pedido.estado !== 'Pendiente') {
        return false;
      }
      pedido.estado = 'Cancelado';
      return true;
    },
    async discard(orderId) {
      const index = pedidos.findIndex(p => p.id_pedido === orderId);
      if (index === -1) return false;
      pedidos.splice(index, 1);
      for (let i = detalles.length - 1; i >= 0; i -= 1) {
        if (detalles[i].id_pedido === orderId) detalles.splice(i, 1);
      }
      for (const [key, value] of outbox) {
        if (value.pedido.id_pedido === orderId) outbox.delete(key);
      }
      return true;
    }
  };
}

async function createPoolFromUrl(connectionString) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 5000
  });
  pool.on('error', () => console.error('Conexión PostgreSQL interrumpida.'));
  return pool;
}

export function createOrderRepository(env = process.env) {
  const mode = env.ORDER_REPOSITORY || 'mock';
  if (mode === 'mock') {
    if (env.NODE_ENV === 'production') {
      throw new Error('Configura persistencia PostgreSQL en producción');
    }
    return createMockOrderRepository();
  }
  // Se prefiere el pool compartido de config/db.js (misma configuración que
  // carrito e inventario) y se deja DATABASE_URL como alternativa explícita.
  const useSharedPool = Boolean(env.DB_HOST);
  if (mode !== 'postgres' || env.DB_ACCESS_ENABLED !== 'true' || (!useSharedPool && !env.DATABASE_URL)) {
    throw new Error('PostgreSQL requiere DB_HOST (o DATABASE_URL) y DB_ACCESS_ENABLED=true tras autorización');
  }
  let repository;
  async function load() {
    repository ||= (async () => {
      const { createPostgresOrderRepository } = await import('./postgresOrderRepository.js');
      const pool = useSharedPool
        ? (await import('../config/db.js')).pool
        : await createPoolFromUrl(env.DATABASE_URL);
      return createPostgresOrderRepository(pool);
    })();
    return repository;
  }
  const adapter = { mode: 'postgres' };
  for (const name of ['findByKey', 'create', 'list', 'get', 'getSalesMetrics', 'markCrm', 'discard', 'markCancelled', 'confirmTransfer']) {
    adapter[name] = async (...args) => {
      try {
        const postgresRepository = await load();
        return await postgresRepository[name](...args);
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        // El 503 genérico ocultaba la causa real (permisos, secuencia
        // desincronizada, columna faltante, conexión rechazada). Se registra y,
        // fuera de producción, se muestra el código de PostgreSQL para poder
        // diagnosticar desde el navegador. Nunca se expone el mensaje del driver.
        const codigo = error.code ?? 'sin código';
        console.error(`[pedidos] ${name} falló (${codigo}): ${error.message}`);
        const pista = process.env.NODE_ENV === 'production' ? '' : ` Código: ${codigo}.`;
        throw new AppError(503, 'PERSISTENCE_UNAVAILABLE', `No se pudo acceder al almacenamiento de pedidos.${pista}`);
      }
    };
  }
  return adapter;
}
