import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPostgresCustomerRepository,
  normalizeRut
} from '../repositories/customerRepository.js';

const row = {
  id_cliente: '1001',
  rut: '17.291.844-3',
  nombre: 'Martín Almeyda',
  correo: 'm.almeyda@cliente.cl',
  telefono: '+56 9 1111 1111',
  direccion: 'Av. Cuatro Esquinas 1420'
};

test('normalizeRut quita puntos, guion y espacios y sube la K', () => {
  assert.equal(normalizeRut('17.291.844-3'), '172918443');
  assert.equal(normalizeRut(' 12.345.678-k '), '12345678K');
  assert.equal(normalizeRut(null), '');
});

test('findByIdentifier busca por correo normalizado y devuelve id numérico', async () => {
  const calls = [];
  const repo = createPostgresCustomerRepository({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [row] };
    }
  });

  const found = await repo.findByIdentifier({ correo: '  M.ALMEYDA@CLIENTE.CL ' });

  assert.equal(found.length, 1);
  assert.equal(found[0].id_cliente, 1001);
  assert.deepEqual(calls[0].params, ['m.almeyda@cliente.cl', null]);
  assert.match(calls[0].sql, /master\.cliente/);
  assert.match(calls[0].sql, /LIMIT 2/);
});

test('findByIdentifier busca por RUT normalizado', async () => {
  const calls = [];
  const repo = createPostgresCustomerRepository({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [row] };
    }
  });

  await repo.findByIdentifier({ rut: '17.291.844-3' });

  assert.deepEqual(calls[0].params, [null, '172918443']);
});

test('findByIdentifier sin correo ni RUT no consulta la BD', async () => {
  let called = false;
  const repo = createPostgresCustomerRepository({
    query: async () => {
      called = true;
      return { rows: [] };
    }
  });

  assert.deepEqual(await repo.findByIdentifier({}), []);
  assert.equal(called, false);
});

test('findByIdCliente consulta por id y devuelve el cliente', async () => {
  const calls = [];
  const repo = createPostgresCustomerRepository({
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows: [row] };
    }
  });

  const found = await repo.findByIdCliente(1001);

  assert.equal(found.id_cliente, 1001);
  assert.deepEqual(calls[0].params, [1001]);
  assert.match(calls[0].sql, /master\.cliente/);
  assert.match(calls[0].sql, /WHERE id_cliente = \$1/);
});

test('findByIdCliente devuelve null si no existe o si el id es inválido', async () => {
  let called = 0;
  const repo = createPostgresCustomerRepository({
    query: async () => {
      called += 1;
      return { rows: [] };
    }
  });

  assert.equal(await repo.findByIdCliente(9999), null);
  assert.equal(await repo.findByIdCliente('abc'), null);
  assert.equal(await repo.findByIdCliente(0), null);
  // 'abc' y 0 se rechazan sin tocar la BD.
  assert.equal(called, 1);
});
