import test from 'node:test';
import assert from 'node:assert/strict';
import {
  issueSession,
  verifySession,
  requireCustomer
} from '../services/sessionService.js';

function authenticate(token) {
  const request = { headers: { authorization: `Bearer ${token}` } };
  let error;
  requireCustomer(request, {}, (result) => { error = result; });
  return { customer: request.customer, error };
}

test('tokens: dos emisiones difieren, payload sin contraseña y cliente válido', () => {
  const customer = {
    id_cliente: 1,
    nombre: 'Test',
    email: 'test@example.invalid',
    password: 'fixture-only'
  };

  const first = issueSession(customer);
  const second = issueSession(customer);

  assert.notEqual(first, second);
  assert.match(first, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

  const payload = verifySession(first);
  assert.equal(payload.sub, 1);
  assert.equal(payload.tipo, 'cliente');
  assert.equal(payload.password, undefined);

  assert.equal(authenticate(first).customer.id_cliente, 1);
  assert.equal(authenticate(`${first}x`).error.status, 401);
  assert.equal(authenticate('token-inventado').error.status, 401);
  assert.equal(authenticate(issueSession({ id_empleado: 1 })).error.status, 403);
});

test('tokens: expiración y secreto obligatorio en producción', (t) => {
  const previousSecret = process.env.AUTH_TOKEN_SECRET;
  const previousEnvironment = process.env.NODE_ENV;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.AUTH_TOKEN_SECRET;
    else process.env.AUTH_TOKEN_SECRET = previousSecret;
    if (previousEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnvironment;
  });

  delete process.env.AUTH_TOKEN_SECRET;
  const base = Date.now();
  const token = issueSession({ id_cliente: 1 });

  t.mock.method(Date, 'now', () => base + 9 * 60 * 60 * 1000);
  assert.equal(authenticate(token).error.status, 401);

  process.env.NODE_ENV = 'production';
  delete process.env.AUTH_TOKEN_SECRET;
  assert.throws(() => issueSession({ id_cliente: 1 }), /AUTH_TOKEN_SECRET/);

  process.env.AUTH_TOKEN_SECRET = 'x'.repeat(32);
  assert.ok(verifySession(issueSession({ id_cliente: 1 })));
});
