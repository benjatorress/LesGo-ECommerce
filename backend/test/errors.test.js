import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError, errorHandler } from '../lib/errors.js';

test('AppError acepta details opcionales', () => {
  const error = new AppError(409, 'STOCK_UNAVAILABLE', 'No hay stock suficiente.', {
    lineas: [{ id_producto: 7, solicitado: 2, reservado: 0, disponible: 1 }]
  });
  assert.equal(error.status, 409);
  assert.equal(error.code, 'STOCK_UNAVAILABLE');
  assert.equal(error.message, 'No hay stock suficiente.');
  assert.deepEqual(error.details, { lineas: [{ id_producto: 7, solicitado: 2, reservado: 0, disponible: 1 }] });

  const sinDetalles = new AppError(503, 'INVENTORY_UNAVAILABLE', 'El módulo no está disponible.');
  assert.equal(sinDetalles.details, undefined);
});

function createRes() {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

test('errorHandler incluye details solo cuando el error los tiene', () => {
  const res = createRes();
  errorHandler(
    new AppError(409, 'STOCK_UNAVAILABLE', 'No hay stock suficiente.', { lineas: [{ id_producto: 7, solicitado: 2, disponible: 1 }] }),
    {},
    res,
    () => {}
  );
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body.details, { lineas: [{ id_producto: 7, solicitado: 2, disponible: 1 }] });

  const res2 = createRes();
  errorHandler(new AppError(503, 'INVENTORY_UNAVAILABLE', 'El módulo no está disponible.'), {}, res2, () => {});
  assert.equal(res2.statusCode, 503);
  assert.equal(res2.body.details, undefined);
});
