import { AppError } from '../lib/errors.js';

const REQUIRED_FIELDS = ['name', 'surname', 'email', 'position'];

export async function crearPostulacion(req, res) {
  const input = req.body || {};
  const payload = {};

  for (const field of REQUIRED_FIELDS) {
    if (typeof input[field] !== 'string' || !input[field].trim()) {
      throw new AppError(400, 'INVALID_POSTULACION', `El campo ${field} es obligatorio.`);
    }
    payload[field] = input[field].trim();
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
    throw new AppError(400, 'INVALID_EMAIL', 'Debes ingresar un correo electrónico válido.');
  }

  for (const field of ['phone', 'notes']) {
    if (input[field] !== undefined && typeof input[field] !== 'string') {
      throw new AppError(400, 'INVALID_POSTULACION', `El campo ${field} debe ser texto.`);
    }
    const value = typeof input[field] === 'string' ? input[field].trim() : '';
    if (value) payload[field] = value;
  }

  const postulacion = await req.app.locals.rrhh.create(payload);
  return res.status(201).json(postulacion);
}
