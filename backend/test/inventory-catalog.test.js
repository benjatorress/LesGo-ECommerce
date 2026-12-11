import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCatalogProduct } from '../adapters/inventoryMapper.js';
import { createInventoryService } from '../services/inventoryService.js';
import { createApp } from '../app.js';

const raw = {
  id_producto: 10,
  id_tema: 2,
  sku: '60494-1',
  nombre_set: 'Dump Truck',
  cant_piezas: 400,
  activo: true,
  url_imagen: 'https://cdn.example.com/10.jpg',
  tema: { id_tema: 2, nombre_tema: 'City' },
  cantidad_disponible: 4
};

test('normalizeCatalogProduct mapea Inventario con el precio de e-Commerce', () => {
  const product = normalizeCatalogProduct(raw, 19990);
  assert.equal(product.id, '10');
  assert.equal(product.name, 'Dump Truck');
  assert.equal(product.code, '60494-1');
  assert.equal(product.theme, 'City');
  assert.equal(product.category, 'City');
  assert.equal(product.price, 19990);
  assert.equal(product.formattedPrice, '$19.990');
  assert.equal(product.pieces, 400);
  assert.equal(product.stock, 4);
  assert.equal(product.image, 'https://cdn.example.com/10.jpg');
  assert.deepEqual(product.images, ['https://cdn.example.com/10.jpg']);
  assert.equal(product.age, '');
  assert.equal(product.description, '');
  assert.equal(product.inventorySource, 'http');
});

test('normalizeCatalogProduct usa placeholder, conserva stock 0 y neutraliza inactivos', () => {
  const sinImagen = normalizeCatalogProduct({ ...raw, url_imagen: null, cantidad_disponible: 0 }, 19990);
  assert.equal(sinImagen.image, '/product-placeholder.svg');
  assert.deepEqual(sinImagen.images, []);
  assert.equal(sinImagen.stock, 0);

  const inactivo = normalizeCatalogProduct({ ...raw, activo: false, cantidad_disponible: 9 }, 19990);
  assert.equal(inactivo.stock, 0);
});

test('normalizeCatalogProduct rechaza datos inválidos de Inventario', () => {
  for (const row of [
    { ...raw, id_producto: null },
    { ...raw, nombre_set: '' },
    { ...raw, cant_piezas: -1 },
    { ...raw, cantidad_disponible: -1 },
    { ...raw, cantidad_disponible: 'mucho' }
  ]) {
    assert.throws(() => normalizeCatalogProduct(row, 19990), { status: 502 });
  }
  assert.throws(() => normalizeCatalogProduct(raw, 0), { status: 502 });
  assert.throws(() => normalizeCatalogProduct(raw, NaN), { status: 502 });
});

const env = {
  INVENTORY_MODE: 'catalog-http',
  INVENTORY_API_URL: 'http://inventario.invalid',
  INVENTORY_CATALOG_PATH: '/api/v1/productos/catalogo',
  INVENTORY_DETAIL_PATH: '/api/v1/productos/{id}',
  INVENTORY_TIMEOUT_MS: '5000',
  INVENTORY_CATALOG_BUDGET_MS: '1000',
  DB_ACCESS_ENABLED: 'true'
};

const pricePool = (prices = [{ id_producto: 10, precio_venta: '19990.00' }]) => ({
  query: async () => ({ rows: prices })
});

test('catalog-http: une Inventario con el precio y oculta los productos sin precio', async () => {
  let calledUrl = '';
  let priceSql = '';
  const pool = {
    query: async (text) => {
      priceSql = text;
      return { rows: [{ id_producto: 10, precio_venta: '19990.00' }] };
    }
  };
  const service = createInventoryService(env, async url => {
    calledUrl = String(url);
    return Response.json([raw, { ...raw, id_producto: 11, nombre_set: 'Sin precio' }]);
  }, pool);
  const list = await service.list();
  assert.equal(calledUrl, 'http://inventario.invalid/api/v1/productos/catalogo');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '10');
  assert.equal(list[0].price, 19990);
  assert.match(priceSql, /FROM ecommerce_ventas\.ecom_catalogo/);
  assert.doesNotMatch(priceSql, /inventario\./);
  assert.match(priceSql, /precio_venta > 0/);
  assert.match(priceSql, /activo/);
});

test('catalog-http: conserva stock 0 y no consulta precios si el catálogo viene vacío', async () => {
  const sinStock = createInventoryService(
    env,
    async () => Response.json([{ ...raw, cantidad_disponible: 0 }]),
    pricePool()
  );
  assert.equal((await sinStock.list())[0].stock, 0);

  let consulted = false;
  const vacio = createInventoryService(env, async () => Response.json([]), {
    query: async () => { consulted = true; return { rows: [] }; }
  });
  assert.deepEqual(await vacio.list(), []);
  assert.equal(consulted, false);
});

test('catalog-http: fallas de Inventario responden 503 INVENTORY_UNAVAILABLE', async () => {
  const connectionFailure = async () => { throw new Error('detalle interno'); };
  for (const fetchImpl of [connectionFailure, async () => new Response('', { status: 500 })]) {
    await assert.rejects(createInventoryService(env, fetchImpl, pricePool()).list(), {
      status: 503,
      code: 'INVENTORY_UNAVAILABLE'
    });
  }

  const timeoutFetch = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  });
  const lento = createInventoryService({ ...env, INVENTORY_TIMEOUT_MS: '5' }, timeoutFetch, pricePool());
  await assert.rejects(lento.list(), { status: 503, code: 'INVENTORY_UNAVAILABLE' });
});

test('catalog-http: falla la consulta de precios responde 503', async () => {
  const service = createInventoryService(env, async () => Response.json([raw]), {
    query: async () => { throw new Error('sin conexión'); }
  });
  await assert.rejects(service.list(), { status: 503, code: 'INVENTORY_UNAVAILABLE' });
});

test('catalog-http: agotar el presupuesto responde 503 aunque la BD no responda', async () => {
  const pool = { query: () => new Promise(() => {}) };
  const service = createInventoryService(
    { ...env, INVENTORY_CATALOG_BUDGET_MS: '20' },
    async () => Response.json([raw]),
    pool
  );
  await assert.rejects(service.list(), { status: 503, code: 'INVENTORY_UNAVAILABLE' });
});

test('catalog-http: contrato inválido responde 502', async () => {
  await assert.rejects(
    createInventoryService(env, async () => Response.json({ productos: [] }), pricePool()).list(),
    { status: 502, code: 'INVENTORY_CONTRACT' }
  );
  await assert.rejects(
    createInventoryService(env, async () => Response.json([{ ...raw, id_producto: 'x' }]), pricePool()).list(),
    { status: 502, code: 'INVENTORY_CONTRACT' }
  );
});

test('catalog-http exige DB_ACCESS_ENABLED, ruta de detalle con {id}, presupuesto y URL válido', () => {
  assert.throws(
    () => createInventoryService({ INVENTORY_MODE: 'postgres' }),
    /INVENTORY_MODE inválido/
  );
  assert.throws(
    () => createInventoryService({ ...env, DB_ACCESS_ENABLED: 'false' }, fetch, pricePool()),
    /DB_ACCESS_ENABLED/
  );
  assert.throws(
    () => createInventoryService({ ...env, INVENTORY_DETAIL_PATH: '/api/v1/productos' }, fetch, pricePool()),
    /\{id\}/
  );
  assert.throws(
    () => createInventoryService({ ...env, INVENTORY_CATALOG_PATH: '' }, fetch, pricePool()),
    /Falta URL/
  );
  assert.throws(
    () => createInventoryService({ ...env, INVENTORY_CATALOG_BUDGET_MS: '0' }, fetch, pricePool()),
    /INVENTORY_CATALOG_BUDGET_MS/
  );
});

test('catalog-http: get por id numérico usa el detalle de Inventario y su precio', async () => {
  let calledUrl = '';
  const service = createInventoryService(env, async url => {
    calledUrl = String(url);
    return Response.json(raw);
  }, pricePool());
  const product = await service.get('10');
  assert.equal(calledUrl, 'http://inventario.invalid/api/v1/productos/10');
  assert.equal(product.id, '10');
  assert.equal(product.price, 19990);
});

test('catalog-http: get inexistente, sin precio o con id inválido responde 404', async () => {
  const notFound = createInventoryService(env, async () => new Response('', { status: 404 }), pricePool());
  await assert.rejects(notFound.get('10'), { status: 404, code: 'PRODUCT_NOT_FOUND' });

  const sinPrecio = createInventoryService(env, async () => Response.json(raw), pricePool([]));
  await assert.rejects(sinPrecio.get('10'), { status: 404, code: 'PRODUCT_NOT_FOUND' });

  let called = false;
  const invalido = createInventoryService(env, async () => {
    called = true;
    return Response.json(raw);
  }, pricePool());
  await assert.rejects(invalido.get('60494-1'), { status: 404, code: 'PRODUCT_NOT_FOUND' });
  await assert.rejects(invalido.get('99999999999'), { status: 404, code: 'PRODUCT_NOT_FOUND' });
  assert.equal(called, false);
});

test('catalog-http: el detalle de un producto inactivo responde 404', async () => {
  const service = createInventoryService(
    env,
    async () => Response.json({ ...raw, activo: false, cantidad_disponible: 9 }),
    pricePool()
  );
  await assert.rejects(service.get('10'), { status: 404, code: 'PRODUCT_NOT_FOUND' });
});

test('GET /api/productos expone el catálogo unido y propaga 503 sin fallback', async t => {
  const inventory = createInventoryService(env, async () => Response.json([raw]), pricePool());
  const app = createApp({ inventory });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;

  const response = await fetch(`${base}/productos`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.source, 'catalog-http');
  assert.equal(body.total, 1);
  assert.equal(body.productos[0].id, '10');
  assert.equal(body.productos[0].name, 'Dump Truck');
  assert.equal(body.productos[0].stock, 4);
  assert.equal(body.productos[0].formattedPrice, '$19.990');

  const caido = createApp({
    inventory: createInventoryService(env, async () => new Response('', { status: 500 }), pricePool())
  });
  const server2 = caido.listen(0, '127.0.0.1');
  await new Promise(resolve => server2.once('listening', resolve));
  try {
    const failed = await fetch(`http://127.0.0.1:${server2.address().port}/api/productos`);
    assert.equal(failed.status, 503);
    const error = await failed.json();
    assert.equal(error.code, 'INVENTORY_UNAVAILABLE');
  } finally {
    await new Promise(resolve => server2.close(resolve));
  }
});
