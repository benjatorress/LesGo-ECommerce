import test from 'node:test';
import assert from 'node:assert/strict';
import { verificarIdentidad } from '../controllers/authController.js';

function makeRequest(body) {
  return { body };
}

function makeResponse() {
  let statusCode;
  let jsonBody;
  return {
    status(code) { statusCode = code; return this; },
    json(body) { jsonBody = body; return this; },
    get statusCode() { return statusCode; },
    get body() { return jsonBody; }
  };
}

test('verificar identidad: campos faltantes devuelven 400', () => {
  const res = makeResponse();
  verificarIdentidad(makeRequest({}), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.reason, 'missing_fields');

  const res2 = makeResponse();
  verificarIdentidad(makeRequest({ email: 'cliente@lesgo.cl' }), res2);
  assert.equal(res2.statusCode, 400);

  const res3 = makeResponse();
  verificarIdentidad(makeRequest({ password: 'password123' }), res3);
  assert.equal(res3.statusCode, 400);
});

test('verificar identidad: correo inexistente devuelve 401', () => {
  const res = makeResponse();
  verificarIdentidad(makeRequest({
    email: 'noexiste@lesgo.cl',
    password: 'password123'
  }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.success, false);
  assert.equal(res.body.reason, 'invalid_credentials');
});

test('verificar identidad: contraseña incorrecta devuelve 401', () => {
  const res = makeResponse();
  verificarIdentidad(makeRequest({
    email: 'cliente@lesgo.cl',
    password: 'wrongpassword'
  }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.success, false);
  assert.equal(res.body.reason, 'invalid_credentials');
});

test('verificar identidad: correo de empleado no es válido (solo clientes)', () => {
  const res = makeResponse();
  verificarIdentidad(makeRequest({
    email: 'vendedor@lesgo.cl',
    password: 'password123'
  }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.success, false);
  assert.equal(res.body.reason, 'invalid_credentials');
});

test('verificar identidad: cliente inactivo devuelve 401', () => {
  const res = makeResponse();
  verificarIdentidad(makeRequest({
    email: 'bloqueado@lesgo.cl',
    password: 'password123'
  }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.success, false);
  assert.equal(res.body.reason, 'user_inactive');
});

test('verificar identidad: cliente activo verifica correctamente', () => {
  const res = makeResponse();
  verificarIdentidad(makeRequest({
    email: 'cliente@lesgo.cl',
    password: 'password123'
  }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.usuario.tipo, 'cliente');
  assert.equal(res.body.usuario.id_cliente, 1);
  assert.equal(res.body.usuario.nombre, 'Valentina Soto');
  assert.equal(res.body.usuario.email, 'cliente@lesgo.cl');
  assert.equal(res.body.usuario.acceso_modulo_ventas, false);
});

test('verificar identidad: segundo cliente activo verifica correctamente', () => {
  const res = makeResponse();
  verificarIdentidad(makeRequest({
    email: 'felipe@lesgo.cl',
    password: 'password123'
  }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.usuario.id_cliente, 2);
  assert.equal(res.body.usuario.nombre, 'Felipe Gómez');
});

test('verificar identidad: ignora mayúsculas/minúsculas en el correo', () => {
  const res = makeResponse();
  verificarIdentidad(makeRequest({
    email: 'CLIENTE@LESGO.CL',
    password: 'password123'
  }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);

  const res2 = makeResponse();
  verificarIdentidad(makeRequest({
    email: '  cliente@lesgo.cl  ',
    password: 'password123'
  }), res2);
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.body.success, true);
});