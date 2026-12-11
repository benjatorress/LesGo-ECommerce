// backend/services/serviceAuth.js
//
// Autenticación de servicio para los endpoints de integración con otros
// módulos del ERP (Ventas -> Logística, Finanzas -> Ventas). No usa sesiones de
// cliente: es una clave estática compartida entre los equipos.
import { createHash, timingSafeEqual } from 'node:crypto';
import { AppError } from '../lib/errors.js';

const sha256 = (value) => createHash('sha256').update(String(value), 'utf8').digest();

/**
 * Token desde `Authorization: Bearer <token>` o `X-Api-Key: <token>`.
 */
function extraerToken(req) {
  const bearer = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (bearer) {
    return bearer;
  }
  const apiKey = req.get('x-api-key')?.trim();
  return apiKey || null;
}

/**
 * Fábrica de middleware de clave de servicio para una integración concreta.
 *
 * - Sin clave configurada en el entorno: 503 (cerrado; no se sirve nada).
 * - Sin token o con token distinto: 401.
 * - La comparación es sobre hashes SHA-256 con `timingSafeEqual`: el resultado
 *   no depende de la longitud del token ni del momento en que difiere.
 *
 * @param {(req: import('express').Request) => string} obtenerClave Clave esperada.
 * @param {string} nombreIntegracion Nombre para el mensaje de 503.
 */
export function requireServiceTokenFor(obtenerClave, nombreIntegracion) {
  return function requireServiceToken(req, res, next) {
    const configurada = String(obtenerClave(req) ?? '').trim();
    if (!configurada) {
      return next(new AppError(
        503,
        'INTEGRATION_NOT_CONFIGURED',
        `La integración con ${nombreIntegracion} no está configurada en este entorno.`
      ));
    }

    const token = extraerToken(req);
    if (!token) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Se requiere un token de servicio.'));
    }

    const esperado = sha256(configurada);
    const recibido = sha256(token);
    if (!timingSafeEqual(esperado, recibido)) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Token de servicio inválido.'));
    }

    return next();
  };
}

// Compatibilidad con la integración existente de Logística.
export const requireServiceToken = requireServiceTokenFor(
  (req) => req.app.locals.logisticaIntegrationApiKey,
  'Logística'
);
