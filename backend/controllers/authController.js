import { randomUUID } from 'node:crypto';
import { CLIENTES } from '../data/usuariosData.js';
import { issueSession } from '../services/sessionService.js';

export const login = async (req, res) => {
  const username = req.body?.username ?? req.body?.email;
  const password = req.body?.password;

  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    return res.status(400).json({
      success: false,
      message: 'Ingresa tu usuario RRHH y contraseña.',
      reason: 'missing_fields'
    });
  }

  if (process.env.NODE_ENV !== 'production') {
    const cliente = CLIENTES.find(item => item.email.toLowerCase() === username.trim().toLowerCase());
    if (cliente) {
      if (cliente.password !== password || cliente.estado !== 'activo') {
        return res.status(401).json({
          success: false,
          message: 'Correo o contraseña incorrectos.',
          reason: 'invalid_credentials'
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Inicio de sesión de demostración como cliente.',
        token: issueSession(cliente),
        usuario: {
          tipo: 'cliente',
          id_cliente: cliente.id_cliente,
          nombre: cliente.nombre,
          nombre_completo: cliente.nombre,
          rut: cliente.rut,
          email: cliente.email,
          direccion: cliente.direccion,
          estado: cliente.estado,
          acceso_modulo_ventas: false
        }
      });
    }
  }

  const { accessToken, user } = await req.app.locals.rrhhAuth.login(username.trim(), password);
  const email = user.username.includes('@') ? user.username : '';
  const nombre = email ? email.split('@')[0] : user.username;

  return res.status(200).json({
    success: true,
    message: 'Inicio de sesión exitoso con RRHH.',
    token: accessToken,
    usuario: {
      tipo: 'empleado',
      id_empleado: user.employeeId,
      nombre,
      nombre_completo: nombre,
      rut: '',
      email,
      estado: 'activo',
      role: user.role,
      roles: user.roles,
      acceso_modulo_ventas: true
    }
  });
};

export const loginWithRrhhSession = async (req, res) => {
  const accessToken = typeof req.body?.accessToken === 'string'
    ? req.body.accessToken.trim()
    : '';

  if (!accessToken) {
    return res.status(400).json({
      success: false,
      message: 'Falta el token de sesión de RRHH.',
      reason: 'missing_fields'
    });
  }

  const rrhhAuth = req.app.locals.rrhhAuth;
  if (!rrhhAuth || rrhhAuth.mode === 'disabled') {
    return res.status(503).json({
      success: false,
      message: 'La integración con RRHH no está configurada.',
      reason: 'auth_unavailable'
    });
  }

  const user = await rrhhAuth.validateSession(accessToken);
  const nombre = user.username.includes('@') ? user.username.split('@')[0] : user.username;

  return res.status(200).json({
    success: true,
    message: 'Sesión iniciada con RRHH.',
    token: accessToken,
    usuario: {
      tipo: 'empleado',
      id_empleado: user.employeeId,
      nombre,
      nombre_completo: nombre,
      rut: '',
      email: user.username.includes('@') ? user.username : '',
      estado: 'activo',
      role: user.role,
      roles: user.roles,
      acceso_modulo_ventas: true
    }
  });
};

/**
 * POST /api/auth/login-cliente  { identificador, password }
 *
 * Login de clientes con contraseña. La contraseña NO se valida aquí ni se
 * almacena: se reenvía al módulo externo de credenciales. Este módulo solo
 * emite su token HMAC cuando el validador responde ok:true con id_cliente.
 *
 * Códigos:
 * - 400: falta identificador o contraseña, o exceden el largo máximo
 * - 401: credenciales inválidas (mensaje genérico, sin enumerar usuarios)
 * - 403: el validador aprobó un id_cliente que no existe en master.cliente
 * - 423: cuenta bloqueada temporalmente
 * - 429: demasiados intentos
 * - 503: validador no configurado, caído o con contrato inválido
 * - 200: token HMAC + datos del cliente
 */
export const loginCliente = async (req, res) => {
  const identificador = typeof req.body?.identificador === 'string'
    ? req.body.identificador.trim()
    : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!identificador || !password) {
    return res.status(400).json({
      success: false,
      message: 'Ingresa tu correo o RUT y tu contraseña.',
      reason: 'missing_fields'
    });
  }

  if (identificador.length > 150 || password.length > 200) {
    return res.status(400).json({
      success: false,
      message: 'El identificador o la contraseña superan el largo permitido.',
      reason: 'invalid_field_length'
    });
  }

  const validator = req.app.locals.authValidator;
  if (!validator || validator.mode === 'disabled') {
    return res.status(503).json({
      success: false,
      message: 'La validación de credenciales no está configurada.',
      reason: 'validator_disabled'
    });
  }

  const result = await validator.validar({
    usuario: identificador,
    password,
    requestId: randomUUID()
  });

  if (!result.approved) {
    const status = result.status === 423 || result.status === 429 ? result.status : 401;
    const messages = {
      423: 'Tu cuenta está bloqueada temporalmente. Inténtalo más tarde.',
      429: 'Demasiados intentos. Espera unos minutos antes de volver a intentar.'
    };
    const reasons = { 423: 'account_locked', 429: 'too_many_attempts' };

    return res.status(status).json({
      success: false,
      message: messages[status] || 'Correo, RUT o contraseña incorrectos.',
      reason: reasons[status] || 'invalid_credentials'
    });
  }

  const idCliente = Number(result.id_cliente);
  if (!Number.isInteger(idCliente) || idCliente <= 0) {
    console.error('[auth] el validador aprobó sin un id_cliente válido');
    return res.status(503).json({
      success: false,
      message: 'El servicio de validación respondió un formato inválido.',
      reason: 'upstream_bad_contract'
    });
  }

  const directory = req.app.locals.customers;
  if (!directory) {
    return res.status(503).json({
      success: false,
      message: 'El directorio de clientes no está disponible.',
      reason: 'directory_unavailable'
    });
  }

  const cliente = await directory.findByIdCliente(idCliente);
  if (!cliente) {
    console.error(`[auth] el validador aprobó id_cliente ${idCliente}, inexistente en master.cliente`);
    return res.status(403).json({
      success: false,
      message: 'Tu cuenta no está habilitada en la tienda. Contacta a soporte.',
      reason: 'customer_not_provisioned'
    });
  }

  const token = issueSession({
    id_cliente: cliente.id_cliente,
    nombre: cliente.nombre,
    rut: cliente.rut,
    email: cliente.correo
  });

  return res.status(200).json({
    success: true,
    message: 'Inicio de sesión exitoso como Cliente.',
    token,
    usuario: {
      tipo: 'cliente',
      id_cliente: cliente.id_cliente,
      nombre: cliente.nombre,
      nombre_completo: cliente.nombre,
      rut: cliente.rut ?? '',
      email: cliente.correo ?? '',
      telefono: cliente.telefono ?? undefined,
      direccion: cliente.direccion ?? undefined,
      estado: 'activo',
      acceso_modulo_ventas: false
    }
  });
};
