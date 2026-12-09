import { randomUUID } from 'node:crypto';
import { EMPLEADOS, CLIENTES } from '../data/usuariosData.js';
import { issueSession } from '../services/sessionService.js';

/**
 * Controlador de Inicio de Sesión
 * Valida credenciales contra tablas 'empleados' y 'clientes'
 * Retorna códigos HTTP:
 * - 400: Campos faltantes (correo o contraseña)
 * - 401: Credenciales incorrectas o usuario inactivo
 * - 200: Autenticación exitosa con Token y datos de usuario
 */
export const login = (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(503).json({
      success: false,
      message: 'Autenticación mock deshabilitada en producción.'
    });
  }
  const { email, password } = req.body || {};

  // Control 1: Validación de campos obligatorios
  if (!email || !password || typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password.trim()) {
    return res.status(400).json({
      success: false,
      message: 'Debe ingresar su correo electrónico y contraseña.',
      reason: 'missing_fields'
    });
  }

  const cleanEmail = email.trim().toLowerCase();
  const cleanPassword = password.trim();

  // Búsqueda en empleados (prioridad para personal ERP)
  const empleado = EMPLEADOS.find(
    (emp) => emp.email.toLowerCase() === cleanEmail
  );

  if (empleado) {
    // Control 2: Validación de contraseña
    if (empleado.password !== cleanPassword) {
      return res.status(401).json({
        success: false,
        message: 'Correo o contraseña incorrectos.',
        reason: 'invalid_credentials'
      });
    }

    // Control 3: Validación de estado del usuario
    if (empleado.estado !== 'activo') {
      return res.status(401).json({
        success: false,
        message: 'Tu cuenta de empleado se encuentra inactiva. Contacta al administrador del ERP o RRHH.',
        reason: 'user_inactive'
      });
    }

    // Generar token de sesión simulado
    const token = issueSession(empleado);

    // Respuesta exitosa (Empleado con acceso al Módulo de Ventas)
    return res.status(200).json({
      success: true,
      message: 'Inicio de sesión exitoso como Empleado.',
      token,
      usuario: {
        tipo: 'empleado',
        id_empleado: empleado.id_empleado,
        id_cargo: empleado.id_cargo,
        id_departamento: empleado.id_departamento,
        nombre: empleado.nombre,
        apellido: empleado.apellido,
        nombre_completo: `${empleado.nombre} ${empleado.apellido}`,
        rut: empleado.rut,
        email: empleado.email,
        telefono: empleado.telefono,
        direccion: empleado.direccion,
        fecha_ingreso: empleado.fecha_ingreso,
        estado: empleado.estado,
        acceso_modulo_ventas: true
      }
    });
  }

  // Búsqueda en clientes (E-Commerce)
  const cliente = CLIENTES.find(
    (cli) => cli.email.toLowerCase() === cleanEmail
  );

  if (cliente) {
    // Control 2: Validación de contraseña
    if (cliente.password !== cleanPassword) {
      return res.status(401).json({
        success: false,
        message: 'Correo o contraseña incorrectos.',
        reason: 'invalid_credentials'
      });
    }

    // Control 3: Validación de estado del cliente
    if (cliente.estado !== 'activo') {
      return res.status(401).json({
        success: false,
        message: 'Tu cuenta de cliente se encuentra suspendida o inactiva.',
        reason: 'user_inactive'
      });
    }

    const token = issueSession(cliente);

    // Respuesta exitosa (Cliente sin acceso al Módulo de Ventas del ERP)
    return res.status(200).json({
      success: true,
      message: 'Inicio de sesión exitoso como Cliente.',
      token,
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

  // Si no se encuentra en empleados ni en clientes
  return res.status(401).json({
    success: false,
    message: 'Correo o contraseña incorrectos.',
    reason: 'invalid_credentials'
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
