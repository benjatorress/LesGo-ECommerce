import { PRODUCTOS } from '../data/productosData.js';
import { normalizeProduct, normalizeDbProduct, normalizeCatalogProduct, readPath } from '../adapters/inventoryMapper.js';
import { createHttpClient, configuredUrl } from './httpClient.js';
import { AppError } from '../lib/errors.js';

export function createInventoryService(env = process.env, fetchImpl = fetch, poolOverride = null) {
  const mode = env.INVENTORY_MODE || 'mock';
  if (!['mock', 'http', 'postgres', 'catalog-http'].includes(mode)) {
    throw new Error('INVENTORY_MODE inválido');
  }
  if (env.NODE_ENV === 'production' && mode === 'mock') {
    throw new Error('Configura Inventario HTTP en producción');
  }
  if ((mode === 'postgres' || mode === 'catalog-http') && env.DB_ACCESS_ENABLED !== 'true') {
    throw new Error(mode === 'postgres'
      ? 'Inventario PostgreSQL requiere DB_ACCESS_ENABLED=true tras autorización'
      : 'catalog-http requiere DB_ACCESS_ENABLED=true para leer los precios');
  }
  const catalogBudgetMs = Number(env.INVENTORY_CATALOG_BUDGET_MS || 10000);
  if (mode === 'catalog-http' && (!Number.isInteger(catalogBudgetMs) || catalogBudgetMs <= 0)) {
    throw new Error('INVENTORY_CATALOG_BUDGET_MS inválido');
  }
  let pool;
  const getPool = async () => {
    pool ||= poolOverride || (await import('../config/db.js')).pool;
    return pool;
  };
  const fields = JSON.parse(env.INVENTORY_FIELD_MAP || '{}');
  const request = createHttpClient({
    timeout: Number(env.INVENTORY_TIMEOUT_MS || 5000),
    token: env.INVENTORY_API_TOKEN,
    fetchImpl
  });
  const listUrl = mode === 'http'
    ? configuredUrl(env.INVENTORY_API_URL, env.INVENTORY_LIST_PATH)
    : null;
  if ((mode === 'http' || mode === 'catalog-http') && !env.INVENTORY_DETAIL_PATH?.includes('{id}')) {
    throw new Error('INVENTORY_DETAIL_PATH requiere {id}');
  }
  const catalogUrl = mode === 'catalog-http'
    ? configuredUrl(env.INVENTORY_API_URL, env.INVENTORY_CATALOG_PATH)
    : null;
  const BASE_SELECT = `
  SELECT p.id_producto, p.sku, p.nombre_set, p.cant_piezas, p.activo,
         t.nombre_tema,
         c.precio_venta,
         COALESCE(s.cantidad_disponible, 0) AS stock
  FROM inventario.inv_producto p
  JOIN inventario.inv_temas t ON t.id_tema = p.id_tema
  JOIN LATERAL (
    SELECT ec.precio_venta
    FROM ecommerce_ventas.ecom_catalogo ec
    WHERE ec.id_producto = p.id_producto
      AND ec.activo
      AND ec.precio_venta > 0
    ORDER BY ec.id_catalogo DESC
    LIMIT 1
  ) c ON TRUE
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(sb.cantidad_disponible), 0) AS cantidad_disponible
    FROM inventario.inv_stock_bodega sb
    WHERE sb.id_producto = p.id_producto
  ) s ON TRUE
  WHERE p.activo
`;
  const LIST_SQL = `${BASE_SELECT} ORDER BY p.id_producto`;
  const DETAIL_SQL = `${BASE_SELECT} AND (p.id_producto::text = $1 OR p.sku = $1) LIMIT 1`;
  const unavailable = () => new AppError(
    503,
    'INVENTORY_UNAVAILABLE',
    'No se pudo consultar Inventario.'
  );

  const fetchCatalog = async (url, options = {}) => {
    try {
      return await request(url, options);
    } catch (error) {
      if (error instanceof AppError && error.code === 'UPSTREAM_UNAVAILABLE') {
        throw unavailable();
      }
      throw error;
    }
  };

  const PRICE_SQL = `
    SELECT id_producto, precio_venta
    FROM ecommerce_ventas.ecom_catalogo
    WHERE activo
      AND precio_venta > 0
      AND id_producto = ANY($1::int[])
    ORDER BY id_catalogo DESC
  `;

  const loadPrices = async (ids) => {
    let rows;
    try {
      ({ rows } = await (await getPool()).query(PRICE_SQL, [ids]));
    } catch (error) {
      console.error('Error consultando precios del catálogo:', error.code, error.message);
      throw unavailable();
    }
    const prices = new Map();
    for (const row of rows) {
      const id = Number(row.id_producto);
      const price = Number(row.precio_venta);
      if (Number.isInteger(id) && id > 0 && Number.isFinite(price) && price > 0 && !prices.has(id)) {
        prices.set(id, price);
      }
    }
    return prices;
  };

  const withBudget = (task, ms) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(unavailable()), ms);
    task.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); }
    );
  });

  const loadCatalogList = async () => {
    const raw = await fetchCatalog(catalogUrl);
    if (!Array.isArray(raw)) {
      throw new AppError(502, 'INVENTORY_CONTRACT', 'Formato de catálogo de Inventario inválido.');
    }
    const ids = raw.map(item => Number(item?.id_producto));
    if (ids.some(id => !Number.isInteger(id) || id <= 0)) {
      throw new AppError(502, 'INVENTORY_CONTRACT', 'Inventario devolvió datos de producto inválidos.');
    }
    if (ids.length === 0) {
      return [];
    }
    const prices = await loadPrices(ids);
    return raw
      .map((item, index) => ({ item, price: prices.get(ids[index]) }))
      .filter(({ price }) => price !== undefined)
      .map(({ item, price }) => normalizeCatalogProduct(item, price));
  };

  const loadCatalogDetail = async (id) => {
    const numericId = Number(id.trim());
    if (!Number.isSafeInteger(numericId) || numericId <= 0 || numericId > 2147483647) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Producto no encontrado.');
    }
    const detailPath = env.INVENTORY_DETAIL_PATH.replace('{id}', encodeURIComponent(String(numericId)));
    const raw = await fetchCatalog(
      configuredUrl(env.INVENTORY_API_URL, detailPath),
      { notFound: true }
    );
    if (!raw || raw.activo === false) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Producto no encontrado.');
    }
    const price = (await loadPrices([numericId])).get(numericId);
    if (price === undefined) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Producto no encontrado.');
    }
    return normalizeCatalogProduct(raw, price);
  };

  return {
    mode,
    async list() {
      if (mode === 'postgres') {
        try {
          const { rows } = await (await getPool()).query(LIST_SQL);
          return rows.map(normalizeDbProduct);
        } catch (error) {
          if (error instanceof AppError) throw error;
          console.error('Error consultando inventario:', error.code, error.message);
          throw new AppError(503, 'INVENTORY_UNAVAILABLE', 'No se pudo consultar Inventario.');
        }
      }
      if (mode === 'mock') {
        return PRODUCTOS.map(product => ({ ...normalizeProduct(product), inventorySource: 'mock' }));
      }
      if (mode === 'catalog-http') {
        return withBudget(loadCatalogList(), catalogBudgetMs);
      }
      const raw = readPath(await request(listUrl), env.INVENTORY_LIST_ROOT);
      if (!Array.isArray(raw)) {
        throw new AppError(502, 'INVENTORY_CONTRACT', 'Formato de catálogo de Inventario inválido.');
      }
      return raw.map(product => ({ ...normalizeProduct(product, fields), inventorySource: 'http' }));
    },
    async get(id) {
      if (typeof id !== 'string' || !id.trim() || ['.', '..'].includes(id) || id.length > 200) {
        throw new AppError(400, 'INVALID_PRODUCT_ID', 'Identificador de producto inválido.');
      }
      if (mode === 'postgres') {
        try {
          const { rows } = await (await getPool()).query(DETAIL_SQL, [id.trim()]);
          if (!rows[0]) {
            throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Producto no encontrado.');
          }
          return normalizeDbProduct(rows[0]);
        } catch (error) {
          if (error instanceof AppError) throw error;
          console.error('Error consultando producto:', error.code, error.message);
          throw new AppError(503, 'INVENTORY_UNAVAILABLE', 'No se pudo consultar Inventario.');
        }
      }
      if (mode === 'catalog-http') {
        return withBudget(loadCatalogDetail(id), catalogBudgetMs);
      }
      let product;
      if (mode === 'mock') {
        product = PRODUCTOS.find(p => p.id === id || p.code === id);
      } else {
        const detailPath = env.INVENTORY_DETAIL_PATH.replace('{id}', encodeURIComponent(id));
        const url = configuredUrl(env.INVENTORY_API_URL, detailPath);
        const response = await request(url, { notFound: true });
        if (response !== null) {
          product = readPath(response, env.INVENTORY_DETAIL_ROOT);
          if (!product) {
            throw new AppError(502, 'INVENTORY_CONTRACT', 'Detalle de Inventario inválido.');
          }
        }
      }
      if (!product) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Producto no encontrado.');
      }
      return {
        ...normalizeProduct(product, mode === 'http' ? fields : {}),
        inventorySource: mode
      };
    }
  };
}
