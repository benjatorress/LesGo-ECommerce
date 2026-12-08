import { createHttpClient, configuredUrl } from './httpClient.js';
import { AppError } from '../lib/errors.js';

/**
 * Servicio de Intención de Compra para CRM.
 *
 * Modos soportados:
 *  - disabled: no registra nada.
 *  - mock:     guarda temporalmente en memoria (default, sin red).
 *  - http:     envía al endpoint externo del CRM (template listo para cuando
 *              el equipo de CRM entregue la URL y el path reales).
 *
 * El modo http requiere CRM_INTENTION_IDEMPOTENCY_SUPPORTED=true para evitar
 * enviar intenciones duplicadas si el endpoint aún no las soporta.
 */
export function createCrmIntentionAdapter(env = process.env, fetchImpl = fetch) {
  const mode = env.CRM_INTENTION_MODE || 'mock';
  if (!['disabled', 'mock', 'http'].includes(mode)) {
    throw new Error('CRM_INTENTION_MODE inválido');
  }
  if (mode === 'http' && env.CRM_INTENTION_IDEMPOTENCY_SUPPORTED !== 'true') {
    throw new Error(
      'CRM_INTENTION_MODE=http requiere CRM_INTENTION_IDEMPOTENCY_SUPPORTED=true ' +
      'antes de habilitar envíos al endpoint externo.'
    );
  }
  const url = mode === 'http'
    ? configuredUrl(env.CRM_INTENTION_API_URL, env.CRM_INTENTION_PATH)
    : null;
  const request = createHttpClient({
    timeout: Number(env.CRM_INTENTION_TIMEOUT_MS || 5000),
    token: env.CRM_INTENTION_API_TOKEN,
    fetchImpl
  });

  // Almacenamiento local solo para modo mock (datos locales)
  const intentions = new Map();
  const intentionIdsByKey = new Map();

  return {
    mode,
    /** Registra una intención de compra. Devuelve { id, status, mode } */
    async send(intention, key) {
      if (mode === 'disabled') {
        return { id: null, status: 'disabled', mode };
      }

      if (mode === 'mock') {
        const fingerprint = JSON.stringify(intention);
        const existing = intentionIdsByKey.get(key);
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya corresponde a otra intención.');
          }
          return { id: existing.id, status: 'registrado', mode };
        }
        const id = `intention_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const record = {
          id,
          idempotencyKey: key,
          ...intention,
          createdAt: new Date().toISOString(),
          status: 'registrado',
          mode: 'mock'
        };
        intentions.set(id, record);
        intentionIdsByKey.set(key, { id, fingerprint });
        return { id, status: 'registrado', mode };
      }

      // ---- Modo HTTP: template para endpoint externo del CRM ----
      // Cuando el equipo de CRM entregue la URL y el path, solo hay que
      // completar las variables de entorno y poner CRM_INTENTION_MODE=http.
      await request(url, {
        method: 'POST',
        body: { ...intention, idempotencyKey: key },
        headers: {
          'Idempotency-Key': key,
          'Content-Type': 'application/json'
        }
      });
      return { id: key, status: 'synced', mode };
    },

    /** Lista todas las intenciones (solo disponible en modo mock) */
    async list() {
      if (mode !== 'mock') {
        throw new AppError(503, 'NOT_AVAILABLE', 'El listado solo está disponible en modo mock.');
      }
      return [...intentions.values()].sort(
        (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
      );
    },

    /** Obtiene una intención por id (solo modo mock) */
    async get(id) {
      if (mode !== 'mock') {
        throw new AppError(503, 'NOT_AVAILABLE', 'La consulta solo está disponible en modo mock.');
      }
      return intentions.get(id) ?? null;
    }
  };
}