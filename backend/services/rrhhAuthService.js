import { AppError } from '../lib/errors.js';
import { configuredUrl, createHttpClient } from './httpClient.js';

function isAuthenticatedUser(user) {
  return typeof user === 'object'
    && user !== null
    && Number.isInteger(user.employeeId)
    && user.employeeId > 0
    && typeof user.username === 'string'
    && typeof user.role === 'string'
    && Array.isArray(user.roles)
    && user.roles.every(role => typeof role === 'string');
}

export function createRrhhAuthAdapter(env = process.env, fetchImpl = fetch) {
  const baseUrl = env.RRHH_AUTH_URL?.trim() || env.RRHH_API_URL?.trim();
  const loginUrl = baseUrl ? configuredUrl(baseUrl, '/auth/login') : null;
  const accessUrl = baseUrl ? configuredUrl(baseUrl, '/auth/modules/ventas/access') : null;
  const request = createHttpClient({
    timeout: Number(env.RRHH_AUTH_TIMEOUT_MS || env.RRHH_TIMEOUT_MS || 5000),
    fetchImpl,
    allowStatus: [400, 401, 403]
  });

  return {
    mode: loginUrl ? 'http' : 'disabled',
    async validateSession(accessToken) {
      if (!loginUrl || !accessUrl) {
        throw new AppError(503, 'RRHH_AUTH_NOT_CONFIGURED', 'El inicio de sesión de empleados no está configurado.');
      }
      if (typeof accessToken !== 'string' || !accessToken) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Inicia sesión nuevamente.');
      }

      const accessResult = await request(accessUrl, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });

      if (accessResult?.status === 401) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Inicia sesión nuevamente.');
      }
      if (accessResult?.status === 403) {
        throw new AppError(403, 'VENTAS_ACCESS_DENIED', 'Tu cuenta RRHH no tiene acceso al módulo de Ventas.');
      }
      if (accessResult?.status) {
        throw new AppError(accessResult.status, 'RRHH_ACCESS_CHECK_FAILED', 'No se pudo validar la sesión de RRHH.');
      }
      if (accessResult?.moduleId !== 'ventas' || accessResult.allowed !== true) {
        throw new AppError(502, 'RRHH_ACCESS_INVALID_RESPONSE', 'RRHH devolvió una respuesta de autorización inválida.');
      }

      const parts = accessToken.split('.');
      if (parts.length !== 3) {
        throw new AppError(401, 'UNAUTHENTICATED', 'El token de RRHH es inválido.');
      }
      let payload;
      try {
        const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        payload = JSON.parse(Buffer.from(normalized, 'base64').toString('utf8'));
      } catch {
        throw new AppError(401, 'UNAUTHENTICATED', 'El token de RRHH es inválido.');
      }
      if (
        payload.source !== 'db'
        || !Number.isInteger(payload.sub)
        || payload.sub <= 0
        || payload.sub !== payload.employeeId
        || typeof payload.username !== 'string'
        || typeof payload.role !== 'string'
        || !Array.isArray(payload.roles)
      ) {
        throw new AppError(401, 'UNAUTHENTICATED', 'El token de RRHH es inválido.');
      }

      return {
        employeeId: payload.employeeId,
        username: payload.username,
        role: payload.role,
        roles: payload.roles
      };
    },
    async login(username, password) {
      if (!loginUrl || !accessUrl) {
        throw new AppError(503, 'RRHH_AUTH_NOT_CONFIGURED', 'El inicio de sesión de empleados no está configurado.');
      }

      const loginResult = await request(loginUrl, {
        method: 'POST',
        body: { username, password }
      });

      if (loginResult?.status) {
        if (loginResult.status === 401) {
          throw new AppError(401, 'INVALID_CREDENTIALS', 'Usuario o contraseña incorrectos.');
        }
        throw new AppError(loginResult.status, 'RRHH_AUTH_REJECTED', 'RRHH rechazó la solicitud de inicio de sesión.');
      }

      const { accessToken, user } = loginResult ?? {};
      if (typeof accessToken !== 'string' || !accessToken || !isAuthenticatedUser(user)) {
        throw new AppError(502, 'RRHH_AUTH_INVALID_RESPONSE', 'RRHH devolvió una respuesta de autenticación inválida.');
      }

      const accessResult = await request(accessUrl, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });

      if (accessResult?.status === 403) {
        throw new AppError(403, 'VENTAS_ACCESS_DENIED', 'Tu cuenta RRHH no tiene acceso al módulo de Ventas.');
      }
      if (accessResult?.status === 401) {
        throw new AppError(502, 'RRHH_ACCESS_CHECK_FAILED', 'RRHH no aceptó la sesión emitida.');
      }
      if (accessResult?.status) {
        throw new AppError(accessResult.status, 'RRHH_ACCESS_CHECK_FAILED', 'No se pudo validar el acceso al módulo de Ventas.');
      }
      if (accessResult?.moduleId !== 'ventas' || accessResult.allowed !== true) {
        throw new AppError(502, 'RRHH_ACCESS_INVALID_RESPONSE', 'RRHH devolvió una respuesta de autorización inválida.');
      }

      return { accessToken, user };
    }
  };
}
