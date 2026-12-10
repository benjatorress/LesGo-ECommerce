// backend/test/logisticaClient.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogisticaReader } from '../services/logisticaClient.js';

const respuestaOk = () => ({
  encontrado: true,
  courier: 'Chilexpress',
  numero_seguimiento: 'CHX-1',
  estado_envio: 'en_reparto',
  fecha_despacho: '2026-11-16T20:48:31.631Z',
  fecha_entrega_estimada: '2026-11-17',
  fecha_entrega: null,
  eventos: [{ fecha: '2026-11-16T20:48:31.890Z', descripcion: 'Preparado', ubicacion: 'La Serena' }],
  historial_eventos: [{ responsable: 'M. Pizarro', estado: 'Preparado' }],
  estado_actual: 'Preparado',
  precio_envio: 22400
});

const fetchQue = (handler) => async (url, opciones) => handler(url, opciones);

test('modo disabled no hace red y devuelve null', async () => {
  let llamadas = 0;
  const logistica = createLogisticaReader(
    { LOGISTICA_MODE: 'disabled' },
    { fetchFn: async () => { llamadas += 1; throw new Error('no debe llamarse'); } }
  );
  assert.equal(logistica.mode, 'disabled');
  assert.equal(await logistica.getByPedido(1), null);
  assert.deepEqual([...(await logistica.getMany([1, 2])).values()], [null, null]);
  assert.equal(llamadas, 0);
});

test('modo mock usa el fixture local sin red', async () => {
  const logistica = createLogisticaReader(
    { LOGISTICA_MODE: 'http', LOGISTICA_API_URL: 'http://x' },
    { ordersMode: 'mock', fetchFn: async () => { throw new Error('no debe llamarse'); } }
  );
  assert.equal(logistica.mode, 'mock');
  assert.equal((await logistica.getByPedido(1))?.numero_seguimiento, 'STK-7781230045');
  assert.equal(await logistica.getByPedido(999), null);
});

test('mapea solo los campos públicos y descarta datos internos', async () => {
  const logistica = createLogisticaReader(
    { LOGISTICA_MODE: 'http', LOGISTICA_API_URL: 'http://logistica:3001/' },
    { fetchFn: fetchQue(async (url) => {
        assert.equal(url, 'http://logistica:3001/api/logistica/ventas/tracking/42');
        return new Response(JSON.stringify(respuestaOk()), { status: 200 });
      }) }
  );
  const envio = await logistica.getByPedido(42);
  assert.deepEqual(Object.keys(envio).sort(), [
    'courier', 'estado_envio', 'eventos', 'fecha_despacho',
    'fecha_entrega', 'fecha_entrega_estimada', 'numero_seguimiento'
  ]);
  assert.equal(envio.courier, 'Chilexpress');
  assert.equal(envio.eventos.length, 1);
  assert.equal(envio.eventos[0].responsable, undefined);
});

test('404 y errores HTTP devuelven null sin lanzar', async () => {
  for (const status of [404, 500]) {
    const logistica = createLogisticaReader(
      { LOGISTICA_MODE: 'http', LOGISTICA_API_URL: 'http://x' },
      { fetchFn: fetchQue(async () => new Response('{}', { status })) }
    );
    assert.equal(await logistica.getByPedido(7), null);
  }
});

test('timeout y JSON inválido devuelven null', async () => {
  const aborta = createLogisticaReader(
    { LOGISTICA_MODE: 'http', LOGISTICA_API_URL: 'http://x', LOGISTICA_TIMEOUT_MS: '20' },
    { fetchFn: fetchQue(async () => { throw Object.assign(new Error('abort'), { name: 'TimeoutError' }); }) }
  );
  assert.equal(await aborta.getByPedido(1), null);

  const invalido = createLogisticaReader(
    { LOGISTICA_MODE: 'http', LOGISTICA_API_URL: 'http://x' },
    { fetchFn: fetchQue(async () => new Response('<html>', { status: 200 })) }
  );
  assert.equal(await invalido.getByPedido(1), null);
});

test('respuesta incompleta se descarta completa', async () => {
  const logistica = createLogisticaReader(
    { LOGISTICA_MODE: 'http', LOGISTICA_API_URL: 'http://x' },
    { fetchFn: fetchQue(async () => new Response(JSON.stringify({ encontrado: true, courier: 'X' }), { status: 200 })) }
  );
  assert.equal(await logistica.getByPedido(1), null);
});

test('caché evita repetir la misma consulta', async () => {
  let llamadas = 0;
  const logistica = createLogisticaReader(
    { LOGISTICA_MODE: 'http', LOGISTICA_API_URL: 'http://x', LOGISTICA_CACHE_TTL_MS: '60000' },
    { fetchFn: fetchQue(async () => { llamadas += 1; return new Response(JSON.stringify(respuestaOk()), { status: 200 }); }) }
  );
  await logistica.getByPedido(5);
  await logistica.getByPedido(5);
  assert.equal(llamadas, 1);
});

test('getMany respeta concurrencia y no duplica ids', async () => {
  let enVuelo = 0;
  let maximo = 0;
  const logistica = createLogisticaReader(
    { LOGISTICA_MODE: 'http', LOGISTICA_API_URL: 'http://x', LOGISTICA_MAX_CONCURRENCY: '2' },
    { fetchFn: fetchQue(async () => {
        enVuelo += 1; maximo = Math.max(maximo, enVuelo);
        await new Promise((r) => setTimeout(r, 5));
        enVuelo -= 1;
        return new Response(JSON.stringify(respuestaOk()), { status: 200 });
      }) }
  );
  const mapa = await logistica.getMany([1, 1, 2, 3]);
  assert.deepEqual([...mapa.keys()].sort(), [1, 2, 3]);
  assert.ok(maximo <= 2);
});

test('LOGISTICA_MODE=http sin URL falla al construir', () => {
  assert.throws(
    () => createLogisticaReader({ LOGISTICA_MODE: 'http', LOGISTICA_API_URL: '' }),
    /LOGISTICA_API_URL/
  );
});
