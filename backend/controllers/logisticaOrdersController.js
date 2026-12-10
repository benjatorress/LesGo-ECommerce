// backend/controllers/logisticaOrdersController.js
//
// Endpoints de integración Ventas -> Logística (solo lectura, token de servicio).
import { AppError } from '../lib/errors.js';

const LIMITE_DEFECTO = 50;
const LIMITE_MAXIMO = 200;

const invalidQuery = (message) => new AppError(400, 'INVALID_QUERY', message);

function parsearLimite(valor) {
  if (valor === undefined || valor === '') {
    return LIMITE_DEFECTO;
  }
  if (!/^\d+$/.test(String(valor))) {
    throw invalidQuery(`limit debe ser un entero entre 1 y ${LIMITE_MAXIMO}.`);
  }
  const limite = Number(valor);
  if (limite < 1 || limite > LIMITE_MAXIMO) {
    throw invalidQuery(`limit debe estar entre 1 y ${LIMITE_MAXIMO}.`);
  }
  return limite;
}

function parsearOffset(valor) {
  if (valor === undefined || valor === '') {
    return 0;
  }
  if (!/^\d+$/.test(String(valor))) {
    throw invalidQuery('offset debe ser un entero mayor o igual a 0.');
  }
  return Number(valor);
}

function parsearFecha(valor, nombre) {
  if (valor === undefined || valor === '') {
    return null;
  }
  const timestamp = Date.parse(String(valor));
  if (!Number.isFinite(timestamp)) {
    throw invalidQuery(`${nombre} debe ser una fecha ISO-8601 válida (ej. 2026-12-01T00:00:00Z).`);
  }
  return new Date(timestamp).toISOString();
}

// En esta versión solo se expone el estado `pagada`: es lo que Logística
// necesita para generar sus OT.
function parsearEstado(valor) {
  if (valor === undefined || valor === '') {
    return 'pagada';
  }
  if (String(valor).toLowerCase() !== 'pagada') {
    throw invalidQuery('Solo se admite estado=pagada en esta versión.');
  }
  return 'pagada';
}

function parsearProductos(valor) {
  if (valor === undefined || valor === '') {
    return true;
  }
  const texto = String(valor).toLowerCase();
  if (texto === 'true') return true;
  if (texto === 'false') return false;
  throw invalidQuery('productos debe ser true o false.');
}

function parsearIdPedido(valor) {
  if (!/^[1-9]\d*$/.test(String(valor))) {
    throw new AppError(400, 'INVALID_ORDER_ID', 'El ID de pedido debe ser un entero positivo.');
  }
  const id = Number(valor);
  return Number.isSafeInteger(id) ? id : null;
}

const conErroresDeBase = (trabajo) => async (req, res) => {
  try {
    return await trabajo(req, res);
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    // Sin este catch el error crudo de pg llegaría al errorHandler como 500
    // genérico; acá se responde 503 con un código estable para Logística.
    console.error(`[integracion-logistica] Fallo consultando pedidos: ${error.message}`);
    throw new AppError(503, 'ORDERS_UNAVAILABLE', 'No se pudieron consultar los pedidos en este momento.');
  }
};

/**
 * GET /api/integracion/logistica/pedidos
 * Listado de pedidos pagados con productos, para polling incremental.
 */
export const getPedidosPagados = conErroresDeBase(async (req, res) => {
  const query = req.query;
  parsearEstado(query.estado);

  const limite = parsearLimite(query.limit);
  const offset = parsearOffset(query.offset);
  const desde = parsearFecha(query.desde, 'desde');
  const hasta = parsearFecha(query.hasta, 'hasta');
  const conProductos = parsearProductos(query.productos);

  const { total, pedidos } = await req.app.locals.logisticaOrders.listPaid({
    desde,
    hasta,
    limit: limite,
    offset,
    conProductos
  });

  return res.json({ success: true, total, limit: limite, offset, pedidos });
});

/**
 * GET /api/integracion/logistica/pedidos/:id_pedido
 * Detalle de un pedido (pagado o no, para conciliación) con sus productos.
 */
export const getPedidoPagadoDetalle = conErroresDeBase(async (req, res) => {
  const idPedido = parsearIdPedido(req.params.id_pedido);
  if (idPedido === null) {
    throw new AppError(400, 'INVALID_ORDER_ID', 'El ID de pedido debe ser un entero positivo.');
  }

  const pedido = await req.app.locals.logisticaOrders.getById(idPedido);
  if (!pedido) {
    throw new AppError(404, 'ORDER_NOT_FOUND', `No encontramos el pedido ${idPedido}.`);
  }

  return res.json({ success: true, pedido });
});
