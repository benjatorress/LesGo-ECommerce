import { AppError } from '../lib/errors.js';

const DEFAULT_TIMEOUT_MS = 3000;
const LOGIN_PATH = 'api/auth/clientes/login';

function isEmail(value) {
  return value.includes('@');
}

/**
 * Adaptador del login de clientes hacia el CRM.
 *
 * El CRM valida `{ usuario, password }` con `usuario` = id_cliente numérico.
 * El cliente escribe correo o RUT, así que este adaptador primero resuelve el
 * identificador contra master.cliente y luego delega la contraseña al CRM.
 *
 * Si CRM_AUTH_URL está vacío, devuelve `{ mode: 'disabled' }` para conservar el
 * comportamiento fail-closed del controlador (503 "validación no configurada").
 */
export function createCrmAuthValidatorClient(env = process.env, { customers, fetchImpl = fetch } = {}) {
  const baseUrl = String(env.CRM_AUTH_URL ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return { mode: 'disabled' };
  }

  const timeout = Number(env.CRM_AUTH_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 10000) {
    throw new Error('CRM_AUTH_TIMEOUT_MS debe ser un entero entre 1 y 10000.');
  }

  if (env.NODE_ENV === 'production' && !baseUrl.startsWith('https://')) {
    throw new Error('CRM_AUTH_URL debe usar https:// en producción.');
  }

  if (!customers || typeof customers.findByIdentifier !== 'function') {
    throw new Error('El directorio de clientes es obligatorio para validar contra el CRM.');
  }

  const url = `${baseUrl}/${LOGIN_PATH}`;

  return {
    mode: 'crm',
    url,

    async validar({ usuario, password, requestId }) {
      const crudo = String(usuario ?? '').trim();
      if (!crudo || typeof password !== 'string' || !password) {
        return { approved: false, motivo: 'credenciales_invalidas', status: 401 };
      }

      const candidatos = await customers.findByIdentifier(
        isEmail(crudo)
          ? { correo: crudo, rut: null }
          : { correo: null, rut: crudo }
      );

      if (!Array.isArray(candidatos) || candidatos.length !== 1) {
        return { approved: false, motivo: 'credenciales_invalidas', status: 401 };
      }

      const cliente = candidatos[0];
      const idCliente = Number(cliente.id_cliente);
      if (!Number.isInteger(idCliente) || idCliente <= 0) {
        return { approved: false, motivo: 'credenciales_invalidas', status: 401 };
      }

      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeout),
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-Request-Id': requestId
          },
          body: JSON.stringify({ usuario: String(idCliente), password })
        });
      } catch {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_UNAVAILABLE',
          'El servicio de validación de credenciales no está disponible. Inténtalo más tarde.'
        );
      }

      const body = await response.json().catch(() => null);

      if (response.status === 401) {
        return { approved: false, motivo: 'credenciales_invalidas', status: 401 };
      }

      if (response.status === 400) {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_BAD_CONTRACT',
          'El CRM rechazó la solicitud de validación del e-commerce.'
        );
      }

      if (!response.ok) {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_UNAVAILABLE',
          'El CRM no pudo validar las credenciales. Inténtalo más tarde.'
        );
      }

      if (!body || typeof body !== 'object' || !body.accessToken || !body.user) {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_BAD_CONTRACT',
          'El CRM respondió un formato de autenticación inválido.'
        );
      }

      const idAprobado = Number(body.user.idCliente ?? body.user.id);
      if (!Number.isInteger(idAprobado) || idAprobado !== idCliente) {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_BAD_CONTRACT',
          'El CRM aprobó un cliente distinto al solicitado.'
        );
      }

      return {
        approved: true,
        id_cliente: idCliente,
        nombre: cliente.nombre ?? null
      };
    }
  };
}
