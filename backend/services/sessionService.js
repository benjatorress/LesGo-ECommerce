import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from '../lib/errors.js';

const TTL_MS = 8 * 60 * 60 * 1000;
// Solo para desarrollo/tests. En producción AUTH_TOKEN_SECRET es obligatorio.
const DEV_SECRET = 'lesgo-dev-only-secret-change-me-32ch';

function getSecret() {
  const secret = process.env.AUTH_TOKEN_SECRET;
  if (secret && secret.length >= 32) {
    return secret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_TOKEN_SECRET es obligatorio en producción (mínimo 32 caracteres).');
  }
  return DEV_SECRET;
}

const toBase64Url = (value) => Buffer.from(value).toString('base64url');
const sign = (data) => createHmac('sha256', getSecret()).update(data).digest('base64url');
const fromBase64Url = (value) => Buffer.from(value, 'base64url').toString('utf8');

/**
 * Emite un token compacto firmado con HMAC-SHA256.
 * No guarda estado en la BD ni en memoria: el token se valida solo.
 * El login de clientes no usa contraseña (decisión de alcance); por eso el
 * token solo prueba que alguien conoce el correo/RUT, no que sea su dueño.
 */
export function issueSession(usuario) {
  const customer = { ...usuario };
  delete customer.password;

  const now = Date.now();
  const payload = {
    sub: customer.id_cliente,
    tipo: customer.id_cliente ? 'cliente' : 'empleado',
    nombre: customer.nombre ?? null,
    rut: customer.rut ?? null,
    correo: customer.email ?? null,
    iat: Math.floor(now / 1000),
    exp: Math.floor((now + TTL_MS) / 1000),
    jti: randomBytes(8).toString('hex')
  };

  const body = toBase64Url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

export function verifySession(token) {
  if (typeof token !== 'string') {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }

  const [body, signature] = parts;
  if (!body || !signature) {
    return null;
  }

  const expected = sign(body);
  const provided = Buffer.from(signature);
  const computed = Buffer.from(expected);
  if (provided.length !== computed.length || !timingSafeEqual(provided, computed)) {
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(body));
  } catch {
    return null;
  }

  if (!payload || typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) {
    return null;
  }

  return payload;
}

export function requireCustomer(req, res, next) {
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
  const session = verifySession(token);

  if (!session) {
    return next(new AppError(401, 'UNAUTHENTICATED', 'Inicia sesión nuevamente.'));
  }

  if (session.tipo !== 'cliente' || !session.sub) {
    return next(new AppError(403, 'CUSTOMER_REQUIRED', 'Se requiere una sesión de cliente.'));
  }

  req.customer = {
    id_cliente: Number(session.sub),
    nombre: session.nombre,
    rut: session.rut,
    email: session.correo
  };

  next();
}
