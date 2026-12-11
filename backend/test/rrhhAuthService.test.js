import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../lib/errors.js';
import { createRrhhAuthAdapter } from '../services/rrhhAuthService.js';

const authenticatedUser = {
  employeeId: 42,
  username: 'analista@lesgo.cl',
  role: 'ANALISTA_VENTAS',
  roles: ['ANALISTA_VENTAS']
};

test('autentica en RRHH y valida el acceso a Ventas con el token emitido', async () => {
  const calls = [];
  const responses = [
    { accessToken: 'jwt-rrhh', user: authenticatedUser },
    { moduleId: 'ventas', allowed: true }
  ];
  const adapter = createRrhhAuthAdapter(
    { RRHH_API_URL: 'http://rrhh.local:3000', RRHH_TIMEOUT_MS: '1000' },
    async (url, options) => {
      calls.push({ url, options });
      return Response.json(responses.shift());
    }
  );

  const result = await adapter.login('analista@lesgo.cl', 'clave');

  assert.equal(result.accessToken, 'jwt-rrhh');
  assert.equal(result.user.employeeId, 42);
  assert.equal(calls[0].url, 'http://rrhh.local:3000/auth/login');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    username: 'analista@lesgo.cl',
    password: 'clave'
  });
  assert.equal(calls[1].url, 'http://rrhh.local:3000/auth/modules/ventas/access');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer jwt-rrhh');
});

test('rechaza empleados sin autorización de RRHH para Ventas', async () => {
  const adapter = createRrhhAuthAdapter(
    { RRHH_AUTH_URL: 'http://rrhh.local:3000' },
    async () => {
      if (calls++ === 0) return Response.json({ accessToken: 'jwt-rrhh', user: authenticatedUser });
      return Response.json({ message: 'Forbidden' }, { status: 403 });
    }
  );
  let calls = 0;

  await assert.rejects(
    adapter.login('sin-rol@lesgo.cl', 'clave'),
    error => error instanceof AppError
      && error.status === 403
      && error.code === 'VENTAS_ACCESS_DENIED'
  );
});

test('no crea una sesión de empleados local si RRHH no está configurado', async () => {
  const adapter = createRrhhAuthAdapter({});

  await assert.rejects(
    adapter.login('empleado@lesgo.cl', 'clave'),
    error => error instanceof AppError
      && error.status === 503
      && error.code === 'RRHH_AUTH_NOT_CONFIGURED'
  );
});
