import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthValidatorClient, createConfiguredAuthValidator } from '../services/authValidatorClient.js';
import { AppError } from '../lib/errors.js';

const ENV = {
  AUTH_VALIDATOR_URL: 'http://validador.local:9000',
  AUTH_VALIDATOR_TOKEN: 'token-de-prueba',
  AUTH_VALIDATOR_TIMEOUT_MS: '3000',
  NODE_ENV: 'test'
};

function fakeFetch(status, body) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => body
    };
  };
  return { fetchImpl, calls };
}

test('sin AUTH_VALIDATOR_URL el cliente queda deshabilitado', () => {
  const client = createAuthValidatorClient({});

  assert.equal(client.mode, 'disabled');
});

test('validar envía el contrato y devuelve aprobación con id_cliente', async () => {
  const { fetchImpl, calls } = fakeFetch(200, {
    ok: true,
    id_cliente: 1001,
    nombre: 'Martín Almeyda'
  });
  const client = createAuthValidatorClient(ENV, { fetchImpl });

  const result = await client.validar({
    usuario: 'm.almeyda@cliente.cl',
    password: 'secreta',
    requestId: 'req-1'
  });

  assert.deepEqual(result, { approved: true, id_cliente: 1001, nombre: 'Martín Almeyda' });
  assert.equal(calls[0].url, 'http://validador.local:9000/api/v1/credenciales/validar');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer token-de-prueba');
  assert.equal(calls[0].options.headers['X-Request-Id'], 'req-1');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    origen: 'ecommerce',
    usuario: 'm.almeyda@cliente.cl',
    password: 'secreta'
  });
});

test('validar traduce un 401 en rechazo genérico', async () => {
  const { fetchImpl } = fakeFetch(401, { ok: false, motivo: 'credenciales_invalidas' });
  const client = createAuthValidatorClient(ENV, { fetchImpl });

  const result = await client.validar({ usuario: 'x', password: 'y', requestId: 'r' });

  assert.deepEqual(result, { approved: false, motivo: 'credenciales_invalidas', status: 401 });
});

test('validar conserva el 423 de cuenta bloqueada', async () => {
  const { fetchImpl } = fakeFetch(423, { ok: false, motivo: 'cuenta_bloqueada', reintentar_en: 300 });
  const client = createAuthValidatorClient(ENV, { fetchImpl });

  const result = await client.validar({ usuario: 'x', password: 'y', requestId: 'r' });

  assert.equal(result.approved, false);
  assert.equal(result.status, 423);
  assert.equal(result.motivo, 'cuenta_bloqueada');
});

test('un 200 sin campo ok es un contrato inválido (503)', async () => {
  const { fetchImpl } = fakeFetch(200, { id_cliente: 1 });
  const client = createAuthValidatorClient(ENV, { fetchImpl });

  await assert.rejects(
    () => client.validar({ usuario: 'x', password: 'y', requestId: 'r' }),
    (error) => error instanceof AppError
      && error.status === 503
      && error.code === 'AUTH_UPSTREAM_BAD_CONTRACT'
  );
});

test('una caída de red se convierte en 503 AUTH_UPSTREAM_UNAVAILABLE', async () => {
  const client = createAuthValidatorClient(ENV, {
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
  });

  await assert.rejects(
    () => client.validar({ usuario: 'x', password: 'y', requestId: 'r' }),
    (error) => error instanceof AppError
      && error.status === 503
      && error.code === 'AUTH_UPSTREAM_UNAVAILABLE'
  );
});

test('en producción exige https', () => {
  assert.throws(
    () => createAuthValidatorClient({ ...ENV, NODE_ENV: 'production' }),
    /https/
  );
});

test('AUTH_VALIDATOR_MODE=crm usa el adaptador del CRM', () => {
  const validator = createConfiguredAuthValidator(
    {
      AUTH_VALIDATOR_MODE: 'crm',
      CRM_AUTH_URL: 'http://crm.local:3000',
      CRM_AUTH_TIMEOUT_MS: '3000',
      NODE_ENV: 'test'
    },
    { customers: { findByIdentifier: async () => [] } }
  );

  assert.equal(validator.mode, 'crm');
  assert.equal(validator.url, 'http://crm.local:3000/api/auth/clientes/login');
});

test('sin AUTH_VALIDATOR_MODE conserva el validador HTTP anterior', () => {
  const validator = createConfiguredAuthValidator(ENV);

  assert.equal(validator.mode, 'http');
});

test('sin configuración queda deshabilitado', () => {
  assert.equal(createConfiguredAuthValidator({}).mode, 'disabled');
});
