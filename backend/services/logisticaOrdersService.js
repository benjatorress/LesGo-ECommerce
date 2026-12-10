// backend/services/logisticaOrdersService.js
//
// Lector de pedidos pagados para el módulo de Logística (solo lectura).
// Logística hace `pull`: consulta estos endpoints para armar sus OT de picking
// y despacho. Nada de este archivo escribe en la BD.
import { pool as poolPorDefecto } from '../config/db.js';
import { comunasByRegion } from '../utils/chileanValidation.js';

// El flujo de pago escribe `Pagada` (paymentRepository.markPaid), pero existen
// filas semilla en minúscula (`pagada`). Comparar en minúsculas no pierde
// ninguna variante. `enviada`/`entregada` quedan fuera: ya salieron y Logística
// ya tiene su OT.
const FILTRO_PAGADA = "lower(p.estado) = 'pagada'";

// `pagado_en` sale del último pago confirmado del pedido; si no lo hay queda
// NULL y el pedido igual aparece (p. ej. transferencia conciliada a mano).
const LATERAL_PAGADO = `
  LEFT JOIN LATERAL (
    SELECT pagado_en
    FROM ecommerce_ventas.ecom_pago
    WHERE id_pedido = p.id_pedido AND estado = 'pagada'
    ORDER BY pagado_en DESC NULLS LAST, id_pago DESC
    LIMIT 1
  ) g ON TRUE`;

const SELECT_PEDIDO = `
  SELECT
    p.id_pedido,
    p.id_cliente,
    p.fecha_pedido,
    p.monto_total,
    p.estado,
    p.direccion_entrega,
    p.comuna_entrega,
    p.ciudad_entrega,
    p.telefono_contacto,
    p.metodo_pago,
    p.observaciones,
    g.pagado_en,
    c.nombre AS cliente_nombre,
    c.rut AS cliente_rut,
    c.telefono AS cliente_telefono,
    ob.payload AS outbox_payload
  FROM ecommerce_ventas.ecom_pedido p
  ${LATERAL_PAGADO}
  LEFT JOIN master.cliente c ON c.id_cliente = p.id_cliente
  LEFT JOIN LATERAL (
    SELECT payload
    FROM ecommerce_ventas.ecom_pedido_outbox
    WHERE id_pedido = p.id_pedido
    LIMIT 1
  ) ob ON TRUE`;

const SQL_LISTADO = `
  ${SELECT_PEDIDO}
  WHERE ${FILTRO_PAGADA}
    AND ($1::timestamptz IS NULL OR g.pagado_en >= $1)
    AND ($2::timestamptz IS NULL OR g.pagado_en < $2)
  ORDER BY g.pagado_en ASC NULLS LAST, p.id_pedido ASC
  LIMIT $3 OFFSET $4`;

const SQL_CONTEO = `
  SELECT count(*)::int AS total
  FROM ecommerce_ventas.ecom_pedido p
  ${LATERAL_PAGADO}
  WHERE ${FILTRO_PAGADA}
    AND ($1::timestamptz IS NULL OR g.pagado_en >= $1)
    AND ($2::timestamptz IS NULL OR g.pagado_en < $2)`;

// Un solo query para todos los pedidos de la página (sin N+1).
const SQL_PRODUCTOS = `
  SELECT
    d.id_pedido,
    d.id_producto,
    d.cantidad,
    d.precio_unitario,
    pr.sku,
    pr.nombre_set
  FROM ecommerce_ventas.ecom_detalle_pedido d
  LEFT JOIN inventario.inv_producto pr ON pr.id_producto = d.id_producto
  WHERE d.id_pedido = ANY($1::int[])
  ORDER BY d.id_pedido, d.id_detalle_ped`;

const SQL_DETALLE = `${SELECT_PEDIDO} WHERE p.id_pedido = $1`;

// --- Región desde la comuna (no está almacenada en ninguna tabla) -----------

const normalizarNombre = (valor) => String(valor ?? '')
  .trim()
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '');

let regionPorComuna = null;

function regionDeComuna(comuna) {
  if (!regionPorComuna) {
    regionPorComuna = new Map();
    for (const [region, comunas] of Object.entries(comunasByRegion())) {
      for (const nombre of comunas) {
        regionPorComuna.set(normalizarNombre(nombre), region);
      }
    }
  }
  const clave = normalizarNombre(comuna);
  return clave ? regionPorComuna.get(clave) ?? null : null;
}

// --- Normalización de valores que vienen crudos de PostgreSQL ---------------

const aIso = (valor) => {
  if (valor === null || valor === undefined || valor === '') {
    return null;
  }
  const fecha = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(fecha.getTime()) ? null : fecha.toISOString();
};

const aSoloFecha = (valor) => aIso(valor)?.slice(0, 10) ?? null;

const aTexto = (valor) => (valor === null || valor === undefined ? null : String(valor));

const parsearOutbox = (payload) => {
  if (!payload) return null;
  if (typeof payload !== 'string') return payload;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
};

/**
 * Fila de `ecom_pedido` (+ pago, cliente y outbox) → objeto del contrato.
 *
 * Decisiones del plan:
 * - D1=A: `envio_seleccionado` en null; Logística asigna transportista/servicio.
 * - D2=A: `direccion_entrega.calle` es el texto libre completo y
 *   `numero/depto/referencia` van en null hasta existir desglose.
 * - `region` se deriva de la comuna; si no se reconoce, null.
 */
export function mapPedido(row, productos = []) {
  const outbox = parsearOutbox(row.outbox_payload);
  const clienteOutbox = outbox?.cliente ?? null;
  const snapshotPorProducto = new Map(
    (outbox?.productos ?? []).map((p) => [Number(p.id_producto), p])
  );

  const mapeados = productos.map((linea) => {
    const snapshot = snapshotPorProducto.get(Number(linea.id_producto));
    return {
      id_producto: Number(linea.id_producto),
      sku: aTexto(linea.sku) ?? aTexto(snapshot?.codigo),
      nombre: aTexto(linea.nombre_set) ?? aTexto(snapshot?.nombre),
      cantidad: Number(linea.cantidad),
      precio_unitario: Number(linea.precio_unitario)
    };
  });

  return {
    id_pedido: Number(row.id_pedido),
    estado: String(row.estado ?? '').toLowerCase(),
    fecha_pedido: aSoloFecha(row.fecha_pedido),
    pagado_en: aIso(row.pagado_en),
    monto_total: Number(row.monto_total),
    metodo_pago: aTexto(row.metodo_pago),
    observaciones: aTexto(row.observaciones) ?? '',
    cliente: {
      id_cliente: Number(row.id_cliente),
      nombre: aTexto(row.cliente_nombre) ?? aTexto(clienteOutbox?.nombre),
      rut: aTexto(row.cliente_rut) ?? aTexto(clienteOutbox?.rut),
      telefono: aTexto(row.cliente_telefono) ?? aTexto(clienteOutbox?.telefono) ?? aTexto(row.telefono_contacto)
    },
    direccion_entrega: {
      calle: aTexto(row.direccion_entrega),
      numero: null,
      depto: null,
      referencia: null,
      comuna: aTexto(row.comuna_entrega),
      region: regionDeComuna(row.comuna_entrega)
    },
    envio_seleccionado: {
      transportista_id: null,
      servicio_id: null
    },
    productos: mapeados
  };
}

// --- Modo mock (fixtures en memoria; solo demo/tests) -----------------------

function createMockLogisticaOrdersReader() {
  const pedidos = [
    {
      id_pedido: 1,
      estado: 'pagada',
      fecha_pedido: '2026-12-01',
      pagado_en: '2026-12-01T15:30:00.000Z',
      monto_total: 179980,
      metodo_pago: 'tarjeta',
      observaciones: '',
      cliente: { id_cliente: 1, nombre: 'Cliente Demo', rut: '12.345.678-5', telefono: '+56912345678' },
      direccion_entrega: {
        calle: 'Av. Siempreviva 742',
        numero: null,
        depto: null,
        referencia: null,
        comuna: 'La Serena',
        region: 'Coquimbo'
      },
      envio_seleccionado: { transportista_id: null, servicio_id: null },
      productos: [
        { id_producto: 1, sku: '60380-1', nombre: 'Downtown', cantidad: 2, precio_unitario: 89990 }
      ]
    }
  ];

  const copia = (pedido, conProductos = true) => {
    const clon = { ...pedido, productos: pedido.productos.map((p) => ({ ...p })) };
    if (!conProductos) {
      delete clon.productos;
    }
    return clon;
  };

  return {
    mode: 'mock',
    async listPaid({ limit = 50, offset = 0, conProductos = true } = {}) {
      const pagina = pedidos.slice(offset, offset + limit).map((p) => copia(p, conProductos));
      return { total: pedidos.length, pedidos: pagina };
    },
    async getById(idPedido) {
      const pedido = pedidos.find((p) => p.id_pedido === Number(idPedido));
      return pedido ? copia(pedido) : null;
    }
  };
}

// --- Fábrica ----------------------------------------------------------------

/**
 * `LOGISTICA_ORDERS_MODE`: `postgres` (default, Neon) | `mock` (fixtures).
 * `options.pool` permite inyectar un pool en tests, igual que en el resto del
 * backend.
 */
export function createLogisticaOrdersReader(env = process.env, options = {}) {
  const modo = String(env.LOGISTICA_ORDERS_MODE ?? 'postgres').trim().toLowerCase();

  if (modo === 'mock') {
    return createMockLogisticaOrdersReader();
  }
  if (modo !== 'postgres') {
    throw new Error("LOGISTICA_ORDERS_MODE debe ser 'postgres' o 'mock'.");
  }

  const databasePool = options.pool ?? poolPorDefecto;

  return {
    mode: 'postgres',
    async listPaid({ desde = null, hasta = null, limit = 50, offset = 0, conProductos = true } = {}) {
      const params = [desde, hasta, limit, offset];
      const { rows } = await databasePool.query(SQL_LISTADO, params);
      const { rows: conteo } = await databasePool.query(SQL_CONTEO, [desde, hasta]);

      const ids = rows.map((fila) => Number(fila.id_pedido));
      const lineas = conProductos && ids.length
        ? (await databasePool.query(SQL_PRODUCTOS, [ids])).rows
        : [];

      const porPedido = new Map();
      for (const linea of lineas) {
        const id = Number(linea.id_pedido);
        if (!porPedido.has(id)) porPedido.set(id, []);
        porPedido.get(id).push(linea);
      }

      const pedidos = rows.map((fila) => {
        const pedido = mapPedido(fila, porPedido.get(Number(fila.id_pedido)) ?? []);
        if (!conProductos) {
          delete pedido.productos;
        }
        return pedido;
      });

      return { total: Number(conteo[0]?.total ?? 0), pedidos };
    },

    // Consultable para cualquier estado (conciliación): si no está pagado se
    // devuelve con `pagado_en: null` y su estado en minúsculas.
    async getById(idPedido) {
      const { rows } = await databasePool.query(SQL_DETALLE, [idPedido]);
      const fila = rows[0];
      if (!fila) {
        return null;
      }
      const { rows: lineas } = await databasePool.query(SQL_PRODUCTOS, [[Number(idPedido)]]);
      return mapPedido(fila, lineas);
    }
  };
}
