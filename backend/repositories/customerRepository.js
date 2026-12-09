import { AppError } from '../lib/errors.js';

/**
 * Directorio de clientes de solo lectura sobre master.cliente.
 * No se crean tablas ni columnas: el esquema ya existe y pertenece a master.
 * El rol de la app necesita GRANT USAGE ON SCHEMA master y
 * GRANT SELECT ON master.cliente (ver docs/plans/2026-11-25-login-cliente-sin-password.md).
 */
const COLUMNS = 'id_cliente, rut, nombre, correo, telefono, direccion';

const SELECT_BY_IDENTIFIER = `
  SELECT ${COLUMNS}
  FROM master.cliente
  WHERE ($1::text IS NOT NULL AND lower(correo) = $1)
     OR ($2::text IS NOT NULL AND regexp_replace(upper(rut), '[^0-9K]', '', 'g') = $2)
  ORDER BY id_cliente
  LIMIT 2
`;

// El validador externo devuelve el id_cliente; esta es la única unión entre
// las credenciales (módulo externo) y los datos del cliente (master.cliente).
const SELECT_BY_ID = `
  SELECT ${COLUMNS}
  FROM master.cliente
  WHERE id_cliente = $1
  LIMIT 1
`;

export function normalizeRut(value) {
  return String(value ?? '').toUpperCase().replace(/[^0-9K]/g, '');
}

function mapRow(row) {
  return { ...row, id_cliente: Number(row.id_cliente) };
}

export function createPostgresCustomerRepository(pool) {
  return {
    mode: 'postgres',

    async findByIdentifier({ correo = null, rut = null } = {}) {
      const normalizedEmail = correo ? String(correo).trim().toLowerCase() : null;
      const normalizedRut = rut ? normalizeRut(rut) : null;

      if (!normalizedEmail && !normalizedRut) {
        return [];
      }

      const { rows } = await pool.query(SELECT_BY_IDENTIFIER, [
        normalizedEmail,
        normalizedRut || null
      ]);

      return rows.map(mapRow);
    },

    async findByIdCliente(idCliente) {
      const id = Number(idCliente);
      if (!Number.isInteger(id) || id <= 0) {
        return null;
      }

      const { rows } = await pool.query(SELECT_BY_ID, [id]);
      return rows[0] ? mapRow(rows[0]) : null;
    }
  };
}

export function createCustomerRepository(env = process.env) {
  const adapter = {
    mode: env.DB_ACCESS_ENABLED === 'true' ? 'postgres' : 'disabled'
  };

  async function withRepository(operation) {
    if (env.DB_ACCESS_ENABLED !== 'true') {
      throw new AppError(
        503,
        'CUSTOMER_DIRECTORY_UNAVAILABLE',
        'El directorio de clientes no está habilitado (DB_ACCESS_ENABLED).'
      );
    }

    try {
      const { pool } = await import('../config/db.js');
      return await operation(createPostgresCustomerRepository(pool));
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      const codigo = error.code ?? 'sin código';
      console.error(`[clientes] consulta falló (${codigo}): ${error.message}`);
      const pista = process.env.NODE_ENV === 'production' ? '' : ` Código: ${codigo}.`;
      throw new AppError(
        503,
        'CUSTOMER_DIRECTORY_UNAVAILABLE',
        `No se pudo consultar el directorio de clientes.${pista}`
      );
    }
  }

  adapter.findByIdentifier = (...args) => withRepository((repo) => repo.findByIdentifier(...args));
  adapter.findByIdCliente = (...args) => withRepository((repo) => repo.findByIdCliente(...args));

  return adapter;
}
