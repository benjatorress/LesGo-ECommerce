import { AppError } from '../lib/errors.js';
import { createHttpClient, configuredUrl } from './httpClient.js';
import { createCrmAuthValidatorClient } from './crmAuthValidatorClient.js';

const DEFAULT_TIMEOUT_MS = 3000;
const VALIDATE_PATH = 'api/v1/credenciales/validar';

/**
 * Cliente del módulo externo que valida credenciales de clientes.
 * Este módulo NO almacena contraseñas: solo reenvía la entrada del usuario
 * y recibe la aprobación con el id_cliente de master.cliente.
 *
 * Si AUTH_VALIDATOR_URL no está definida, el cliente queda en modo
 * 'disabled' y el login de clientes responde 503 (fail closed).
 */
export function createAuthValidatorClient(env = process.env, { fetchImpl } = {}) {
  const baseUrl = String(env.AUTH_VALIDATOR_URL ?? '').trim();
  if (!baseUrl) {
    return { mode: 'disabled' };
  }

  const timeout = Number(env.AUTH_VALIDATOR_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 10000) {
    throw new Error('AUTH_VALIDATOR_TIMEOUT_MS debe ser un entero entre 1 y 10000.');
  }

  const url = configuredUrl(baseUrl, VALIDATE_PATH);
  if (env.NODE_ENV === 'production' && !url.startsWith('https://')) {
    throw new Error('AUTH_VALIDATOR_URL debe usar https:// en producción.');
  }

  const token = String(env.AUTH_VALIDATOR_TOKEN ?? '').trim();
  const http = createHttpClient({
    timeout,
    token,
    ...(fetchImpl ? { fetchImpl } : {}),
    // 200/401/423/429 son resultados de negocio, no fallas de transporte.
    // Incluir 200 hace que la respuesta siempre tenga la forma { status, body }.
    allowStatus: [200, 400, 401, 403, 423, 429]
  });

  return {
    mode: 'http',
    url,

    async validar({ usuario, password, requestId }) {
      let response;
      try {
        response = await http(url, {
          method: 'POST',
          headers: { 'X-Request-Id': requestId },
          body: { origen: 'ecommerce', usuario, password }
        });
      } catch {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_UNAVAILABLE',
          'El servicio de validación de credenciales no está disponible. Inténtalo más tarde.'
        );
      }

      if (!response || typeof response !== 'object' || !Number.isInteger(response.status)) {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_BAD_CONTRACT',
          'El servicio de validación respondió un formato inválido.'
        );
      }

      const { status, body } = response;
      if (!body || typeof body !== 'object') {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_BAD_CONTRACT',
          'El servicio de validación respondió un formato inválido.'
        );
      }

      if (status === 200) {
        if (body.ok === true) {
          return { approved: true, id_cliente: body.id_cliente ?? null, nombre: body.nombre ?? null };
        }
        if (body.ok === false) {
          return { approved: false, motivo: body.motivo ?? 'credenciales_invalidas', status: 401 };
        }
        throw new AppError(
          503,
          'AUTH_UPSTREAM_BAD_CONTRACT',
          'El servicio de validación respondió un formato inválido.'
        );
      }

      if (status === 400 || status === 403) {
        throw new AppError(
          503,
          'AUTH_UPSTREAM_BAD_CONTRACT',
          'El servicio de validación rechazó la solicitud del e-commerce.'
        );
      }

      return { approved: false, motivo: body.motivo ?? 'credenciales_invalidas', status };
    }
  };
}

/**
 * Elige el validador según AUTH_VALIDATOR_MODE:
 * - `crm`  -> login de clientes del CRM (CRM_AUTH_URL).
 * - `http` -> validador externo del contrato anterior (AUTH_VALIDATOR_URL).
 * - vacío  -> se comporta como `http`; sin URL queda deshabilitado.
 */
export function createConfiguredAuthValidator(env = process.env, { customers, fetchImpl } = {}) {
  const mode = String(env.AUTH_VALIDATOR_MODE ?? '').trim().toLowerCase();

  if (mode === 'crm') {
    return createCrmAuthValidatorClient(env, {
      customers,
      ...(fetchImpl ? { fetchImpl } : {})
    });
  }

  return createAuthValidatorClient(env, fetchImpl ? { fetchImpl } : {});
}
