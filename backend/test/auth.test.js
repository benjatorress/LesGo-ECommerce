import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { verifySession } from '../services/sessionService.js';
import { AppError } from '../lib/errors.js';

const cliente = {
  id_cliente: 1001,
  rut: '17.291.844-3',
  nombre: 'Martín Almeyda',
  correo: 'm.almeyda@cliente.cl',
  telefono: '+56 9 1111 1111',
  direccion: 'Av. Cuatro Esquinas 1420'
};

function fakeValidator(result) {
  const calls = [];
  return {
    mode: 'http',
    calls,
    async validar(args) {
      calls.push(args);
      if (result instanceof Error) {
        throw result;
      }
      return result;
    }
  };
}

function fakeCustomers(customer) {
  const calls = [];
  return {
    calls,
    async findByIdCliente(id) {
      calls.push(id);
      return customer;
    }
  };
}

async function withServer({ customers, authValidator }, work) {
  const server = createApp({ customers, authValidator }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await work(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const login = (base, body) => fetch(`${base}/api/auth/login-cliente`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

test('login-cliente: exige identificador y contraseña', async () => {
  const customers = fakeCustomers(cliente);
  const authValidator = fakeValidator({ approved: false, status: 401, motivo: 'credenciales_invalidas' });

  await withServer({ customers, authValidator }, async (base) => {
    assert.equal((await login(base, {})).status, 400);
    assert.equal((await login(base, { identificador: '   ', password: 'x' })).status, 400);
    assert.equal((await login(base, { identificador: 'a@b.cl' })).status, 400);

    const largo = await login(base, { identificador: 'a@b.cl', password: 'x'.repeat(201) });
    assert.equal(largo.status, 400);
    assert.equal((await largo.json()).reason, 'invalid_field_length');
  });
});

test('login-cliente: sin validador configurado responde 503 y no emite token', async () => {
  await withServer(
    { customers: fakeCustomers(cliente), authValidator: { mode: 'disabled' } },
    async (base) => {
      const response = await login(base, {
        identificador: 'm.almeyda@cliente.cl',
        password: 'secreta'
      });
      assert.equal(response.status, 503);
      const data = await response.json();
      assert.equal(data.reason, 'validator_disabled');
      assert.equal(data.token, undefined);
    }
  );
});

test('login-cliente: aprobado emite token y nunca devuelve la contraseña', async () => {
  const customers = fakeCustomers(cliente);
  const authValidator = fakeValidator({ approved: true, id_cliente: 1001, nombre: 'Martín Almeyda' });

  await withServer({ customers, authValidator }, async (base) => {
    const response = await login(base, {
      identificador: '  m.almeyda@cliente.cl ',
      password: 'secreta'
    });
    assert.equal(response.status, 200);
    const data = await response.json();

    assert.equal(authValidator.calls.length, 1);
    assert.equal(authValidator.calls[0].usuario, 'm.almeyda@cliente.cl');
    assert.equal(authValidator.calls[0].password, 'secreta');
    assert.match(authValidator.calls[0].requestId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(customers.calls, [1001]);

    const payload = verifySession(data.token);
    assert.equal(payload.sub, 1001);
    assert.equal(payload.tipo, 'cliente');

    assert.equal(data.usuario.email, 'm.almeyda@cliente.cl');
    assert.equal('password' in data.usuario, false);
    assert.equal(JSON.stringify(data).includes('secreta'), false);
  });
});

test('login-cliente: rechazo devuelve 401 genérico sin token', async () => {
  const customers = fakeCustomers(cliente);
  const authValidator = fakeValidator({ approved: false, status: 401, motivo: 'credenciales_invalidas' });

  await withServer({ customers, authValidator }, async (base) => {
    const response = await login(base, { identificador: 'nadie@lesgo.cl', password: 'mala' });
    assert.equal(response.status, 401);
    const data = await response.json();
    assert.equal(data.reason, 'invalid_credentials');
    assert.equal(data.message, 'Correo, RUT o contraseña incorrectos.');
    assert.equal(data.token, undefined);
    assert.deepEqual(customers.calls, []);
  });
});

test('login-cliente: cuenta bloqueada devuelve 423', async () => {
  const authValidator = fakeValidator({ approved: false, status: 423, motivo: 'cuenta_bloqueada' });

  await withServer({ customers: fakeCustomers(cliente), authValidator }, async (base) => {
    const response = await login(base, { identificador: 'm.almeyda@cliente.cl', password: 'mala' });
    assert.equal(response.status, 423);
    const data = await response.json();
    assert.equal(data.reason, 'account_locked');
    assert.equal(data.token, undefined);
  });
});

test('login-cliente: aprobado sin cliente local devuelve 403', async () => {
  const customers = fakeCustomers(null);
  const authValidator = fakeValidator({ approved: true, id_cliente: 9999, nombre: 'Fantasma' });

  await withServer({ customers, authValidator }, async (base) => {
    const response = await login(base, { identificador: 'fantasma@lesgo.cl', password: 'secreta' });
    assert.equal(response.status, 403);
    const data = await response.json();
    assert.equal(data.reason, 'customer_not_provisioned');
    assert.equal(data.token, undefined);
    assert.deepEqual(customers.calls, [9999]);
  });
});

test('login-cliente: caída del validador devuelve 503, nunca 401', async () => {
  const authValidator = fakeValidator(
    new AppError(503, 'AUTH_UPSTREAM_UNAVAILABLE', 'El servicio de validación no está disponible.')
  );

  await withServer({ customers: fakeCustomers(cliente), authValidator }, async (base) => {
    const response = await login(base, { identificador: 'm.almeyda@cliente.cl', password: 'secreta' });
    assert.equal(response.status, 503);
    const data = await response.json();
    assert.equal(data.code, 'AUTH_UPSTREAM_UNAVAILABLE');
    assert.equal(data.token, undefined);
  });
});

test('el login legado del ERP sigue funcionando', async () => {
  await withServer(
    { customers: fakeCustomers(null), authValidator: { mode: 'disabled' } },
    async (base) => {
      const response = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'vendedor@lesgo.cl', password: 'password123' })
      });
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.ok(data.token);
      assert.equal(data.usuario.tipo, 'empleado');
    }
  );
});

test('forgot-password ya no existe', async () => {
  await withServer(
    { customers: fakeCustomers(null), authValidator: { mode: 'disabled' } },
    async (base) => {
      const response = await fetch(`${base}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'x@y.cl' })
      });
      assert.equal(response.status, 404);
    }
  );
});
