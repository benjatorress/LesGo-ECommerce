import { randomUUID } from 'node:crypto';
import { AppError } from '../lib/errors.js';

const parseId = (value) => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  const text = String(value ?? '');
  return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null;
};

const REQUIRED_FIELDS = [
  'productos',
  'monto_total',
  'canal_origen'
];

/**
 * Controlador de Intención de Compra para CRM.
 *
 * Valida los campos requeridos y delega en el adaptador de CRM.
 * Endpoint: POST /api/crm/intencion-compra
 */
export const registrarIntencionCompra = async (req, res) => {
  const input = req.body || {};
  const customer = req.customer;
  const idCliente = parseId(customer?.id_cliente);
  if (idCliente === null) {
    throw new AppError(401, 'CUSTOMER_REQUIRED', 'Se requiere una sesión de cliente.');
  }

  // Validar campos obligatorios
  const missing = REQUIRED_FIELDS.filter(field => {
    const value = input[field];
    return value === undefined || value === null || value === '';
  });
  if (missing.length > 0) {
    throw new AppError(400, 'MISSING_FIELDS', `Campos requeridos faltantes: ${missing.join(', ')}.`);
  }

  // Validar que productos sea un array no vacío
  if (!Array.isArray(input.productos) || input.productos.length === 0) {
    throw new AppError(400, 'INVALID_PRODUCTS', 'El campo productos debe ser un array con al menos un elemento.');
  }

  // Validar monto_total numérico positivo
  const monto = Number(input.monto_total);
  if (!Number.isFinite(monto) || monto <= 0) {
    throw new AppError(400, 'INVALID_MONTO', 'El monto_total debe ser un número positivo.');
  }

  if (typeof input.canal_origen !== 'string' || !input.canal_origen.trim()) {
    throw new AppError(400, 'INVALID_CHANNEL', 'El canal_origen debe ser un texto no vacío.');
  }

  if (input.id_cliente !== undefined) {
    const requestedId = parseId(input.id_cliente);
    if (requestedId === null) {
      throw new AppError(400, 'INVALID_CLIENT_ID', 'El id_cliente debe ser un entero positivo.');
    }
    if (requestedId !== idCliente) {
      throw new AppError(403, 'CUSTOMER_MISMATCH', 'El cliente no coincide con la sesión.');
    }
  }

  const idempotencyKey = input.idempotencyKey ?? `intention-${randomUUID()}`;
  if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(idempotencyKey)) {
    throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'La clave de idempotencia debe tener entre 8 y 128 caracteres válidos.');
  }

  const intention = {
    id_cliente: idCliente,
    nombre_cliente: customer.nombre,
    email: customer.email,
    rut: customer.rut,
    productos: input.productos,
    monto_total: monto,
    canal_origen: input.canal_origen.trim()
  };

  const crmIntentionAdapter = req.app.locals.crmIntention;
  const result = await crmIntentionAdapter.send(intention, idempotencyKey);
  if (result.status === 'disabled') {
    throw new AppError(503, 'CRM_INTENTION_DISABLED', 'No se pudo registrar la intención de compra para CRM.');
  }

  return res.status(201).json({
    success: true,
    message: 'Intención de compra registrada para CRM.',
    intention: {
      id: result.id,
      idempotencyKey,
      status: result.status,
      mode: result.mode,
      creadoEn: new Date().toISOString()
    }
  });
};

/**
 * Listar intenciones registradas (solo modo mock).
 * Endpoint: GET /api/crm/intenciones
 */
export const listarIntenciones = async (req, res) => {
  const crmIntentionAdapter = req.app.locals.crmIntention;
  const intenciones = await crmIntentionAdapter.list();

  return res.json({
    success: true,
    total: intenciones.length,
    intenciones
  });
};

/**
 * Obtener una intención por id (solo modo mock).
 * Endpoint: GET /api/crm/intenciones/:id
 */
export const obtenerIntencion = async (req, res) => {
  const id = req.params.id;
  if (!id || typeof id !== 'string') {
    throw new AppError(400, 'INVALID_ID', 'El id de la intención es requerido.');
  }

  const crmIntentionAdapter = req.app.locals.crmIntention;
  const intencion = await crmIntentionAdapter.get(id);

  if (!intencion) {
    throw new AppError(404, 'INTENTION_NOT_FOUND', 'No se encontró la intención de compra.');
  }

  return res.json({
    success: true,
    intencion
  });
};