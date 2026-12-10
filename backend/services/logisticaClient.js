// backend/services/logisticaClient.js
import { getEnvioPorPedido } from '../data/logisticaData.js';

/**
 * Cliente de solo lectura hacia Logística. No escribe nada y no lanza:
 * ante cualquier fallo devuelve null para que el portal muestre "sin seguimiento".
 *
 * Modos:
 * - mock: fixtures locales (solo cuando los pedidos también son mock).
 * - http: GET {LOGISTICA_API_URL}{LOGISTICA_TRACKING_PATH}/{id_pedido}.
 * - disabled: siempre null (default; no hay endpoints desplegados todavía).
 */
const RUTA_POR_DEFECTO = '/api/logistica/ventas/tracking';
const TIMEOUT_POR_DEFECTO_MS = 2000;
const CACHE_TTL_POR_DEFECTO_MS = 60000;
const CONCURRENCIA_POR_DEFECTO = 4;
const PRESUPUESTO_POR_DEFECTO_MS = 1500;
const MAX_EVENTOS = 50;
const MAX_CACHE = 500;
const ESTADOS_ENVIO = new Set(['en_transito', 'en_reparto', 'entregado']);

const enteroPositivo = (valor, porDefecto) => {
  const n = Number(valor);
  return Number.isSafeInteger(n) && n > 0 ? n : porDefecto;
};

const texto = (valor, max = 200) =>
  typeof valor === 'string' && valor.trim() ? valor.trim().slice(0, max) : null;

const fechaISO = (valor) =>
  typeof valor === 'string' && !Number.isNaN(Date.parse(valor)) ? valor : null;

/** Convierte la respuesta de Logística al shape que ya consume el portal. */
export function mapearTracking(data) {
  if (!data || data.encontrado !== true) return null;

  const courier = texto(data.courier, 80) ?? texto(data.transportista, 80);
  const numero = texto(data.numero_seguimiento, 80) ?? texto(data.num_seguimiento, 80);
  const estado = texto(data.estado_envio, 20);
  const despacho = fechaISO(data.fecha_despacho);
  const estimada = typeof data.fecha_entrega_estimada === 'string'
    ? data.fecha_entrega_estimada.slice(0, 10)
    : null;

  if (!courier || !numero || !ESTADOS_ENVIO.has(estado) || !despacho || !estimada) return null;

  const eventos = Array.isArray(data.eventos)
    ? data.eventos
        .filter((evento) => evento && fechaISO(evento.fecha))
        .slice(-MAX_EVENTOS)
        .map((evento) => ({
          fecha: evento.fecha,
          descripcion: texto(evento.descripcion, 300) ?? 'Actualización de envío',
          ubicacion: texto(evento.ubicacion, 120) ?? '—'
        }))
    : [];

  return {
    courier,
    numero_seguimiento: numero,
    estado_envio: estado,
    fecha_despacho: despacho,
    fecha_entrega_estimada: estimada,
    fecha_entrega: fechaISO(data.fecha_entrega),
    eventos
  };
}

export function createLogisticaReader(env = process.env, { ordersMode, fetchFn = fetch } = {}) {
  if (ordersMode === 'mock') {
    return {
      mode: 'mock',
      getByPedido: async (id) => getEnvioPorPedido(id),
      getMany: async (ids) => new Map((ids ?? []).map((id) => [id, getEnvioPorPedido(id)]))
    };
  }

  const modo = String(env.LOGISTICA_MODE ?? 'disabled').trim().toLowerCase();
  if (modo !== 'http') {
    return {
      mode: 'disabled',
      getByPedido: async () => null,
      getMany: async (ids) => new Map((ids ?? []).map((id) => [id, null]))
    };
  }

  const baseUrl = String(env.LOGISTICA_API_URL ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('LOGISTICA_MODE=http requiere LOGISTICA_API_URL (ej. http://localhost:3001).');
  }

  const ruta = `/${String(env.LOGISTICA_TRACKING_PATH ?? RUTA_POR_DEFECTO).replace(/^\/+/, '')}`;
  const token = String(env.LOGISTICA_API_TOKEN ?? '').trim();
  const timeoutMs = enteroPositivo(env.LOGISTICA_TIMEOUT_MS, TIMEOUT_POR_DEFECTO_MS);
  const ttlMs = enteroPositivo(env.LOGISTICA_CACHE_TTL_MS, CACHE_TTL_POR_DEFECTO_MS);
  const concurrencia = enteroPositivo(env.LOGISTICA_MAX_CONCURRENCY, CONCURRENCIA_POR_DEFECTO);
  const presupuestoMs = enteroPositivo(env.LOGISTICA_BUDGET_MS, PRESUPUESTO_POR_DEFECTO_MS);

  const cache = new Map();

  const leerCache = (id) => {
    const hit = cache.get(id);
    if (!hit) return undefined;
    if (hit.expira <= Date.now()) {
      cache.delete(id);
      return undefined;
    }
    return hit.valor;
  };

  const guardarCache = (id, valor) => {
    cache.set(id, { valor, expira: Date.now() + ttlMs });
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  };

  const getByPedido = async (idPedido, { deadline = Infinity } = {}) => {
    if (!Number.isSafeInteger(idPedido) || idPedido <= 0) return null;

    const cacheado = leerCache(idPedido);
    if (cacheado !== undefined) return cacheado;

    const restante = Math.min(timeoutMs, deadline - Date.now());
    if (restante <= 0) return null;

    let resultado = null;
    try {
      const respuesta = await fetchFn(`${baseUrl}${ruta}/${idPedido}`, {
        headers: {
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        signal: AbortSignal.timeout(restante)
      });

      if (respuesta.ok) {
        resultado = mapearTracking(await respuesta.json());
      } else if (respuesta.status !== 404) {
        console.warn(`[Logística] pedido ${idPedido}: HTTP ${respuesta.status}`);
      }
    } catch (error) {
      console.warn(`[Logística] pedido ${idPedido}: sin respuesta (${error?.name ?? 'Error'})`);
    }

    guardarCache(idPedido, resultado);
    return resultado;
  };

  const getMany = async (ids) => {
    const unicos = [...new Set((ids ?? []).filter((id) => Number.isSafeInteger(id) && id > 0))];
    const salida = new Map();
    const pendientes = [];

    for (const id of unicos) {
      const cacheado = leerCache(id);
      if (cacheado !== undefined) salida.set(id, cacheado);
      else pendientes.push(id);
    }

    const deadline = Date.now() + presupuestoMs;
    let cursor = 0;

    const trabajador = async () => {
      while (cursor < pendientes.length && Date.now() < deadline) {
        const id = pendientes[cursor];
        cursor += 1;
        salida.set(id, await getByPedido(id, { deadline }));
      }
    };

    await Promise.allSettled(
      Array.from({ length: Math.min(concurrencia, pendientes.length) }, trabajador)
    );

    for (const id of pendientes) {
      if (!salida.has(id)) salida.set(id, null);
    }
    return salida;
  };

  return { mode: 'http', getByPedido, getMany };
}
