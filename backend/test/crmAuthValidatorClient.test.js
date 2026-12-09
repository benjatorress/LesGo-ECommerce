import test from 'node:test';
import assert from 'node:assert/strict';
import { createCrmAuthValidatorClient } from '../services/crmAuthValidatorClient.js';
import { AppError } from '../lib/errors.js';

const ENV = {
  CRM_AUTH_URL: 'http://crm.local:3000',
  CRM_AUTH_TIMEOUT_MS: '3000',
  NODE_ENV: 'test'
};

const CLIENTE = {
  id_cliente: 1,
  rut: '11.111.111-1',
  correo: 'cliente1@demo.cl',
  nombre: 'Cliente Demo 1'
};

function fakeDirectory(rows) {
  const calls = [];
  return {
    calls,
    async findByIdentifier(args) {
      calls.push(args);
      return rows;
    }
  };
}

function fakeCrm(status, body, { throws = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (throws) {
      throw new Error('ECONNREFUSED');
    }
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => body
    };
  };
  return { fetchImpl, calls };
}

const CRM_OK = {
  accessToken: 'jwt-crm',
  user: {
    id: 1,
    username: '1',
    role: 'Cliente',
    idCliente: 1,
    tipo: 'cliente',
    source: 'db'
  }
};

test('sin CRM_AUTH_URL el adaptador queda deshabilitado', () => {
  const client = createCrmAuthValidatorClient({}, { customers: fakeDirectory([]) });

  assert.equal(client.mode, 'disabled');
});

test('resuelve un correo a id_cliente contra el directorio', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const client = createCrmAuthValidatorClient(ENV, {
    customers,
    // No debe tocarse la red en esta tarea; el 401 mantiene el test estable
    // cuando Task 2 agregue la llamada al CRM.
    fetchImpl: async () => ({ status: 401, ok: false, json: async () => ({}) })
  });

  const result = await client.validar({
    usuario: 'cliente1@demo.cl',
    password: 'demo1234',
    requestId: 'req-1'
  });

  // Task 2 completará la llamada al CRM; por ahora el match no aprueba.
  assert.deepEqual(result, { approved: false, motivo: 'credenciales_invalidas', status: 401 });
  assert.deepEqual(customers.calls, [{ correo: 'cliente1@demo.cl', rut: null }]);
});

test('resuelve un RUT sin tratarlo como correo', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const client = createCrmAuthValidatorClient(ENV, {
    customers,
    fetchImpl: async () => ({ status: 401, ok: false, json: async () => ({}) })
  });

  await client.validar({
    usuario: '11.111.111-1',
    password: 'demo1234',
    requestId: 'req-2'
  });

  // El repositorio normaliza el RUT; el adaptador le pasa el texto original.
  assert.deepEqual(customers.calls, [{ correo: null, rut: '11.111.111-1' }]);
});

test('un identificador sin match responde 401 genérico', async () => {
  const customers = fakeDirectory([]);
  const client = createCrmAuthValidatorClient(ENV, { customers });

  const result = await client.validar({
    usuario: 'nadie@demo.cl',
    password: 'x',
    requestId: 'req-3'
  });

  assert.deepEqual(result, { approved: false, motivo: 'credenciales_invalidas', status: 401 });
  assert.deepEqual(customers.calls, [{ correo: 'nadie@demo.cl', rut: null }]);
});

test('un identificador ambiguo responde 401 genérico', async () => {
  const customers = fakeDirectory([CLIENTE, { ...CLIENTE, id_cliente: 2 }]);
  const client = createCrmAuthValidatorClient(ENV, { customers });

  const result = await client.validar({
    usuario: 'cliente1@demo.cl',
    password: 'demo1234',
    requestId: 'req-4'
  });

  assert.deepEqual(result, { approved: false, motivo: 'credenciales_invalidas', status: 401 });
});

test('rechaza credenciales vacías sin consultar el directorio', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const client = createCrmAuthValidatorClient(ENV, { customers });

  const sinUsuario = await client.validar({ usuario: '  ', password: 'x', requestId: 'r' });
  const sinPassword = await client.validar({ usuario: 'cliente1@demo.cl', password: '', requestId: 'r' });

  assert.deepEqual(sinUsuario, { approved: false, motivo: 'credenciales_invalidas', status: 401 });
  assert.deepEqual(sinPassword, { approved: false, motivo: 'credenciales_invalidas', status: 401 });
  assert.deepEqual(customers.calls, []);
});

test('exige un timeout válido', () => {
  assert.throws(
    () => createCrmAuthValidatorClient(
      { ...ENV, CRM_AUTH_TIMEOUT_MS: '0' },
      { customers: fakeDirectory([]) }
    ),
    /CRM_AUTH_TIMEOUT_MS/
  );
});

test('exige el directorio de clientes', () => {
  assert.throws(
    () => createCrmAuthValidatorClient(ENV, {}),
    /directorio de clientes/
  );
});

test('aprueba con el id_cliente cuando el CRM responde 200', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl, calls } = fakeCrm(200, CRM_OK);
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  const result = await client.validar({
    usuario: 'cliente1@demo.cl',
    password: 'demo1234',
    requestId: 'req-1'
  });

  assert.deepEqual(result, { approved: true, id_cliente: 1, nombre: 'Cliente Demo 1' });
  assert.equal(calls[0].url, 'http://crm.local:3000/api/auth/clientes/login');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].options.headers['X-Request-Id'], 'req-1');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    usuario: '1',
    password: 'demo1234'
  });
  assert.equal(JSON.stringify(calls[0].options.body).includes('cliente1@demo.cl'), false);
});

test('también aprueba si el CRM responde 201 (POST de creación)', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl } = fakeCrm(201, CRM_OK);
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  const result = await client.validar({
    usuario: '11.111.111-1',
    password: 'demo1234',
    requestId: 'req-2'
  });

  assert.deepEqual(result, { approved: true, id_cliente: 1, nombre: 'Cliente Demo 1' });
});

test('un 200 sin accessToken es un contrato inválido (503)', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl } = fakeCrm(200, { user: { idCliente: 1 } });
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  await assert.rejects(
    () => client.validar({ usuario: 'cliente1@demo.cl', password: 'demo1234', requestId: 'r' }),
    (error) => error.status === 503 && error.code === 'AUTH_UPSTREAM_BAD_CONTRACT'
  );
});

test('un 200 con un id_cliente distinto al resuelto es un contrato inválido (503)', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl } = fakeCrm(200, {
    accessToken: 'jwt-crm',
    user: { id: 2, idCliente: 2 }
  });
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  await assert.rejects(
    () => client.validar({ usuario: 'cliente1@demo.cl', password: 'demo1234', requestId: 'r' }),
    (error) => error.status === 503 && error.code === 'AUTH_UPSTREAM_BAD_CONTRACT'
  );
});

test('un 401 del CRM se traduce en rechazo genérico', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl } = fakeCrm(401, {
    statusCode: 401,
    message: 'Credenciales de cliente inválidas'
  });
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  const result = await client.validar({
    usuario: 'cliente1@demo.cl',
    password: 'mala',
    requestId: 'r'
  });

  assert.deepEqual(result, { approved: false, motivo: 'credenciales_invalidas', status: 401 });
});

test('un 400 del CRM es un contrato inválido (503)', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl } = fakeCrm(400, { statusCode: 400, message: 'Bad Request' });
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  await assert.rejects(
    () => client.validar({ usuario: 'cliente1@demo.cl', password: 'demo1234', requestId: 'r' }),
    (error) => error.status === 503 && error.code === 'AUTH_UPSTREAM_BAD_CONTRACT'
  );
});

test('un 404 del CRM se traduce en 503 (URL o ruta mal configurada)', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl } = fakeCrm(404, { message: 'Cannot POST' });
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  await assert.rejects(
    () => client.validar({ usuario: 'cliente1@demo.cl', password: 'demo1234', requestId: 'r' }),
    (error) => error.status === 503 && error.code === 'AUTH_UPSTREAM_UNAVAILABLE'
  );
});

test('un 500 del CRM se traduce en 503', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl } = fakeCrm(500, { message: 'Internal error' });
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  await assert.rejects(
    () => client.validar({ usuario: 'cliente1@demo.cl', password: 'demo1234', requestId: 'r' }),
    (error) => error.status === 503 && error.code === 'AUTH_UPSTREAM_UNAVAILABLE'
  );
});

test('una caída de red se convierte en 503 AUTH_UPSTREAM_UNAVAILABLE', async () => {
  const customers = fakeDirectory([CLIENTE]);
  const { fetchImpl } = fakeCrm(200, CRM_OK, { throws: true });
  const client = createCrmAuthValidatorClient(ENV, { customers, fetchImpl });

  await assert.rejects(
    () => client.validar({ usuario: 'cliente1@demo.cl', password: 'demo1234', requestId: 'r' }),
    (error) => error.status === 503 && error.code === 'AUTH_UPSTREAM_UNAVAILABLE'
  );
});

test('en producción exige https', () => {
  assert.throws(
    () => createCrmAuthValidatorClient({ ...ENV, NODE_ENV: 'production' }, { customers: fakeDirectory([]) }),
    /https/
  );
});
