import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../app.js';
import { verifySession } from '../services/sessionService.js';
import { AppError } from '../lib/errors.js';
import { createCrmAuthValidatorClient } from '../services/crmAuthValidatorClient.js';

const cliente = {
  id_cliente: 1001,
  rut: '17.291.844-3',
  nombre: 'Martín Almeyda',
  correo: 'm.almeyda@cliente.cl',
  telefono: '+56 9 1111 1111',
  direccion: 'Av. Cuatro Esquinas 1420'
};

const clienteCrm = {
  id_cliente: 1,
  rut: '11.111.111-1',
  nombre: 'Cliente Demo 1',
  correo: 'cliente1@demo.cl',
  telefono: '+56 9 1111 1111',
  direccion: 'Av. Demo 1'
};

test('login-cliente: correo + contraseña válidos contra el CRM emiten token', async () => {
  const customers = {
    identifiers: [],
    ids: [],
    async findByIdentifier(args) {
      customers.identifiers.push(args);
      return [{ id_cliente: 1, nombre: 'Cliente Demo 1' }];
    },
    async findByIdCliente(id) {
      customers.ids.push(id);
      return id === 1 ? clienteCrm : null;
    }
  };

  const authValidator = createCrmAuthValidatorClient(
    {
      CRM_AUTH_URL: 'http://crm.local:3000',
      CRM_AUTH_TIMEOUT_MS: '3000',
      NODE_ENV: 'test'
    },
    {
      customers,
      fetchImpl: async (url, options) => {
        assert.equal(url, 'http://crm.local:3000/api/auth/clientes/login');
        assert.deepEqual(JSON.parse(options.body), {
          usuario: '1',
          password: 'demo1234'
        });
        return {
          status: 200,
          ok: true,
          json: async () => ({
            accessToken: 'jwt-crm',
            user: { id: 1, username: '1', idCliente: 1, tipo: 'cliente' }
          })
        };
      }
    }
  );

  await withServer({ customers, authValidator }, async (base) => {
    const response = await login(base, {
      identificador: 'cliente1@demo.cl',
      password: 'demo1234'
    });

    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.success, true);
    assert.ok(data.token);
    assert.equal(data.usuario.id_cliente, 1);
    assert.equal(data.usuario.email, 'cliente1@demo.cl');
    assert.equal('password' in data.usuario, false);
    assert.equal(JSON.stringify(data).includes('demo1234'), false);
    assert.deepEqual(customers.identifiers, [{ correo: 'cliente1@demo.cl', rut: null }]);
    assert.deepEqual(customers.ids, [1]);
  });
});

test('login-cliente: RUT válido contra el CRM emiten token', async () => {
  const customers = {
    async findByIdentifier() {
      return [{ id_cliente: 1, nombre: 'Cliente Demo 1' }];
    },
    async findByIdCliente(id) {
      return id === 1 ? clienteCrm : null;
    }
  };

  const authValidator = createCrmAuthValidatorClient(
    {
      CRM_AUTH_URL: 'http://crm.local:3000',
      CRM_AUTH_TIMEOUT_MS: '3000',
      NODE_ENV: 'test'
    },
    {
      customers,
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        json: async () => ({
          accessToken: 'jwt-crm',
          user: { id: 1, idCliente: 1 }
        })
      })
    }
  );

  await withServer({ customers, authValidator }, async (base) => {
    const response = await login(base, {
      identificador: '11.111.111-1',
      password: 'demo1234'
    });

    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.usuario.id_cliente, 1);
  });
});

test('login-cliente: contraseña incorrecta en el CRM devuelve 401 sin token', async () => {
  const customers = {
    async findByIdentifier() {
      return [{ id_cliente: 1, nombre: 'Cliente Demo 1' }];
    },
    async findByIdCliente() {
      return clienteCrm;
    }
  };

  const authValidator = createCrmAuthValidatorClient(
    {
      CRM_AUTH_URL: 'http://crm.local:3000',
      CRM_AUTH_TIMEOUT_MS: '3000',
      NODE_ENV: 'test'
    },
    {
      customers,
      fetchImpl: async () => ({
        status: 401,
        ok: false,
        json: async () => ({ statusCode: 401, message: 'Credenciales de cliente inválidas' })
      })
    }
  );

  await withServer({ customers, authValidator }, async (base) => {
    const response = await login(base, {
      identificador: 'cliente1@demo.cl',
      password: 'mala'
    });

    assert.equal(response.status, 401);
    const data = await response.json();
    assert.equal(data.reason, 'invalid_credentials');
    assert.equal(data.token, undefined);
  });
});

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

async function withServer({ customers, authValidator, rrhhAuth }, work) {
  const app = createApp({ customers, authValidator, rrhhAuth });
  const server = app.listen(0, '127.0.0.1');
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

test('el login de empleados valida credenciales y acceso a Ventas con RRHH', async () => {
  const calls = [];
  const rrhhAuth = {
    async login(username, password) {
      calls.push({ username, password });
      return {
        accessToken: 'jwt-rrhh',
        user: {
          employeeId: 42,
          username: 'analista@lesgo.cl',
          role: 'ANALISTA_VENTAS',
          roles: ['ANALISTA_VENTAS']
        }
      };
    }
  };

  await withServer(
    { customers: fakeCustomers(null), authValidator: { mode: 'disabled' }, rrhhAuth },
    async (base) => {
      const response = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'analista@lesgo.cl', password: 'password123' })
      });
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.token, 'jwt-rrhh');
      assert.equal(data.usuario.tipo, 'empleado');
      assert.equal(data.usuario.id_empleado, 42);
      assert.equal(data.usuario.roles[0], 'ANALISTA_VENTAS');
      assert.equal(data.usuario.acceso_modulo_ventas, true);
      assert.deepEqual(calls, [{ username: 'analista@lesgo.cl', password: 'password123' }]);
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

test('health muestra el modo del validador configurado', async () => {
  await withServer(
    { customers: fakeCustomers(null), authValidator: { mode: 'crm' } },
    async (base) => {
      const response = await fetch(`${base}/api/health`);
      const data = await response.json();
      assert.equal(data.authValidator, 'crm');
    }
  );
});
