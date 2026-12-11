import { PRODUCTOS } from '../data/productosData.js';
import { createHttpClient, configuredUrl } from './httpClient.js';
import { AppError } from '../lib/errors.js';

const RESERVE_PATH = '/api/v1/movimientos/reserva';
const RELEASE_PATH = '/api/v1/movimientos/liberacion';
const RESERVATION_PATH = '/api/v1/reservas';

export function createInventoryMovementService(env = process.env, fetchImpl = fetch) {
  const inventoryMode = env.INVENTORY_MODE || 'mock';
  if (!['mock', 'http', 'catalog-http'].includes(inventoryMode)) {
    throw new Error('INVENTORY_MODE inválido');
  }
  const mode = inventoryMode === 'mock' ? 'mock' : 'http';
  if (env.NODE_ENV === 'production' && mode !== 'http') {
    throw new Error('INVENTORY_MODE debe ser http o catalog-http en producción');
  }
  if (mode === 'http') {
    if (!env.INVENTORY_API_URL?.trim()) {
      throw new Error('INVENTORY_API_URL es obligatorio para reservar stock en Inventario');
    }
    if (!env.INVENTORY_API_TOKEN?.trim()) {
      throw new Error('INVENTORY_API_TOKEN es obligatorio para reservar stock en Inventario');
    }
  }

  const base = mode === 'http' ? env.INVENTORY_API_URL : null;
  const reserveUrl = mode === 'http'
    ? configuredUrl(base, RESERVE_PATH)
    : null;
  const releaseUrl = mode === 'http'
    ? configuredUrl(base, RELEASE_PATH)
    : null;
  const lookupPath = RESERVATION_PATH;

  const request = createHttpClient({
    timeout: Number(env.INVENTORY_TIMEOUT_MS || 5000),
    token: env.INVENTORY_API_TOKEN,
    fetchImpl,
    // 400/401/404/409 son resultados de negocio: el llamador decide la política.
    allowStatus: [200, 201, 204, 400, 401, 404, 409]
  });

  const history = [];

  const unavailable = () => new AppError(503, 'INVENTORY_UNAVAILABLE', 'El módulo de Inventario no está disponible. Inténtalo más tarde.');
  const notAuthorized = () => new AppError(503, 'INVENTORY_UNAUTHORIZED', 'Inventario rechazó la credencial del E-Commerce. Revisa INVENTORY_API_TOKEN.');
  const invalidContract = (context) => new AppError(502, 'INVENTORY_CONTRACT', `Respuesta inesperada de Inventario al ${context}.`);

  const enteroPositivo = (value) => {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  };

  const normalizarLineas = (lineas) => {
    if (!Array.isArray(lineas) || lineas.length === 0) {
      throw new AppError(400, 'INVALID_ORDER', 'El pedido no tiene líneas para reservar.');
    }
    const porProducto = new Map();
    for (const linea of lineas) {
      const id = enteroPositivo(linea?.id_producto);
      const cantidad = enteroPositivo(linea?.cantidad);
      if (id === null || cantidad === null) {
        throw new AppError(400, 'INVALID_ORDER', 'El id de producto y la cantidad deben ser un entero positivo válido.');
      }
      const key = String(id);
      porProducto.set(key, { id_producto: id, cantidad: (porProducto.get(key)?.cantidad ?? 0) + cantidad });
    }
    return [...porProducto.values()];
  };

  const mensaje = (body) => Array.isArray(body?.message)
    ? body.message.join(' ')
    : (typeof body?.message === 'string' ? body.message : '');

  const esCancelado = (body) => /cancelad|liberad/i.test(mensaje(body));

  const normalizarReserva = (body) => {
    const lineas = Array.isArray(body?.lineas)
      ? body.lineas
      : (Array.isArray(body?.detalles) ? body.detalles : []);
    return {
      idMovimiento: Number.isSafeInteger(Number(body?.id_movimiento)) ? Number(body.id_movimiento) : null,
      idPedido: enteroPositivo(body?.id_pedido),
      estado: typeof body?.estado === 'string' ? body.estado : null,
      lineas: lineas.map((l) => ({ id_producto: l.id_producto, cantidad: Number(l.cantidad) }))
    };
  };

  const reservasMock = new Map();

  const mockFindProducto = (idProducto) => PRODUCTOS.find((p) => String(p.id) === String(idProducto) || String(p.code) === String(idProducto));

  const mockReserve = async ({ idPedido, lineas }) => {
    const id = String(idPedido ?? '');
    const reserva = [...reservasMock.entries()].find(([key]) => key === id)?.[1];
    if (reserva) {
      if (reserva.estado === 'PENDIENTE') {
        return { status: 'reserved', ...reserva };
      }
      if (reserva.estado === 'ANULADO') {
        throw new AppError(409, 'ORDER_RESERVATION_RELEASED', 'El pedido fue cancelado; crea un pedido nuevo.');
      }
      throw new AppError(409, 'ORDER_NOT_PAYABLE', 'La reserva ya fue despachada.');
    }
    if (!Array.isArray(lineas) || lineas.length === 0) {
      throw new AppError(400, 'INVALID_ORDER', 'El pedido no tiene líneas para reservar.');
    }
    const requerimientos = new Map();
    for (const linea of lineas) {
      const producto = mockFindProducto(linea.id_producto);
      const cantidad = Number(linea.cantidad);
      const key = producto ? String(producto.id) : String(linea.id_producto);
      requerimientos.set(key, (requerimientos.get(key) ?? 0) + (Number.isFinite(cantidad) ? cantidad : 0));
    }
    for (const [key, cantidad] of requerimientos) {
      const producto = mockFindProducto(key);
      if (!producto) continue;
      const stock = Number(producto.stock ?? 0);
      if (cantidad > stock) {
        throw new AppError(409, 'STOCK_UNAVAILABLE', `Stock insuficiente para el producto ${producto.id}`, {
          lineas: [{ id_producto: key, solicitado: cantidad, reservado: 0, disponible: stock }]
        });
      }
    }
    const detalles = [...requerimientos.entries()].map(([key, cantidad]) => ({ id_producto: key, cantidad }));
    for (const detalle of detalles) {
      const producto = mockFindProducto(detalle.id_producto);
      if (producto) {
        producto.stock = Math.max(0, Number(producto.stock) - detalle.cantidad);
      }
    }
    const nuevaReserva = { idPedido: id, idMovimiento: null, estado: 'PENDIENTE', lineas: detalles };
    reservasMock.set(id, nuevaReserva);
    history.push({ idPedido: id, lineas: detalles, status: 'reserved', timestamp: new Date().toISOString() });
    return { status: 'reserved', ...nuevaReserva };
  };

  const mockRelease = async (idPedido) => {
    const id = String(idPedido ?? '');
    const reserva = [...reservasMock.entries()].find(([key]) => key === id)?.[1];
    if (!reserva) {
      return { status: 'not_found' };
    }
    if (reserva.estado === 'ANULADO') {
      return { status: 'already_released' };
    }
    if (reserva.estado === 'COMPLETADO') {
      return { status: 'completed', message: 'La reserva ya fue despachada.' };
    }
    for (const linea of reserva.lineas) {
      const producto = mockFindProducto(linea.id_producto);
      if (producto) {
        producto.stock = Number(producto.stock) + linea.cantidad;
      }
    }
    reserva.estado = 'ANULADO';
    history.push({ idPedido: id, status: 'released', timestamp: new Date().toISOString() });
    return { status: 'released', ...reserva };
  };

  const mockGet = async (idPedido) => {
    const id = String(idPedido ?? '');
    const reserva = [...reservasMock.entries()].find(([key]) => key === id)?.[1];
    return reserva ? { ...reserva } : null;
  };

  async function reserve({ idPedido, lineas }) {
    const pedido = enteroPositivo(idPedido);
    if (pedido === null) {
      throw new AppError(400, 'INVALID_ORDER_ID', 'El ID del pedido debe ser un entero positivo.');
    }

    if (mode === 'disabled') {
      return { status: 'disabled' };
    }
    if (mode === 'mock') {
      return mockReserve({ idPedido: pedido, lineas });
    }

    const normalizadas = normalizarLineas(lineas);

    let response;
    try {
      response = await request(reserveUrl, {
        method: 'POST',
        body: { id_pedido: pedido, lineas: normalizadas }
      });
    } catch (error) {
      throw unavailable();
    }

    history.push({
      idPedido: pedido,
      lineas: normalizadas,
      status: response?.status === 409 ? 'out_of_stock_conflict' : 'reserved',
      httpStatus: response?.status ?? null,
      timestamp: new Date().toISOString()
    });

    if (response?.status === 201 || response?.status === 200) {
      return { status: 'reserved', ...normalizarReserva(response.body) };
    }
    if (response?.status === 409) {
      if (esCancelado(response.body)) {
        throw new AppError(409, 'ORDER_RESERVATION_RELEASED', mensaje(response.body) || 'El pedido fue cancelado; crea un pedido nuevo.');
      }
      throw new AppError(
        409,
        'STOCK_UNAVAILABLE',
        mensaje(response.body) || 'No hay stock suficiente.',
        {
          lineas: normalizadas.map((l) => ({
            id_producto: l.id_producto,
            solicitado: l.cantidad,
            reservado: 0,
            disponible: null
          }))
        }
      );
    }
    if (response?.status === 404) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', mensaje(response.body) || 'Producto no encontrado.');
    }
    if (response?.status === 401) {
      throw notAuthorized();
    }
    throw invalidContract('reservar');
  }

  async function release(idPedido) {
    const pedido = enteroPositivo(idPedido);
    if (pedido === null) {
      throw new AppError(400, 'INVALID_ORDER_ID', 'El ID del pedido debe ser un entero positivo.');
    }

    if (mode === 'disabled') {
      return { status: 'disabled' };
    }
    if (mode === 'mock') {
      return mockRelease(pedido);
    }

    let response;
    try {
      response = await request(releaseUrl, {
        method: 'POST',
        body: { id_pedido: pedido }
      });
    } catch (error) {
      throw unavailable();
    }

    if (response?.status === 201 || response?.status === 200) {
      return { status: 'released', ...normalizarReserva(response.body) };
    }
    if (response?.status === 404) {
      return { status: 'not_found' };
    }
    if (response?.status === 409) {
      return { status: 'completed', message: mensaje(response.body) || 'La reserva ya fue despachada.' };
    }
    if (response?.status === 401) {
      throw notAuthorized();
    }
    throw invalidContract('liberar');
  }

  async function getReservation(idPedido) {
    const pedido = enteroPositivo(idPedido);
    if (pedido === null || mode === 'disabled') {
      return null;
    }
    if (mode === 'mock') {
      return mockGet(pedido);
    }

    const url = new URL(configuredUrl(base, lookupPath));
    url.searchParams.set('id_pedido', String(pedido));

    let response;
    try {
      response = await request(url.toString(), { notFound: true });
    } catch (error) {
      throw unavailable();
    }
    if (response === null) {
      return null;
    }
    if (response?.status === 200) {
      return normalizarReserva(response.body);
    }
    if (response?.status === 401) {
      throw notAuthorized();
    }
    throw invalidContract('consultar la reserva');
  }

  return {
    mode,
    history,
    reserve,
    release,
    getReservation
  };
}
