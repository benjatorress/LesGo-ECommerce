// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { getSession, loginApi, loginEmpleadoApi } from './api';

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it('envía identificador y contraseña, y guarda la sesión', async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({
    success: true,
    message: 'ok',
    token: 'payload.firma',
    usuario: {
      tipo: 'cliente',
      id_cliente: 1001,
      nombre: 'Martín Almeyda',
      nombre_completo: 'Martín Almeyda',
      rut: '17.291.844-3',
      email: 'm.almeyda@cliente.cl',
      estado: 'activo',
      acceso_modulo_ventas: false
    }
  }));
  vi.stubGlobal('fetch', fetchMock);

  const result = await loginApi({
    identificador: '  m.almeyda@cliente.cl ',
    password: 'secreta'
  });

  expect(result.success).toBe(true);
  expect(fetchMock).toHaveBeenCalledWith('/api/auth/login-cliente', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identificador: 'm.almeyda@cliente.cl', password: 'secreta' })
  });
  expect(getSession().usuario?.id_cliente).toBe(1001);
  expect(getSession().token).toBe('payload.firma');
});

it('no inventa una sesión local cuando el servidor no responde', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

  const result = await loginApi({ identificador: 'm.almeyda@cliente.cl', password: 'secreta' });

  expect(result.success).toBe(false);
  expect(result.reason).toBe('network_error');
  expect(getSession().usuario).toBeNull();
  expect(getSession().token).toBeNull();
});

it('traduce un 503 del backend en auth_unavailable sin crear sesión', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(
    {
      success: false,
      code: 'AUTH_UPSTREAM_UNAVAILABLE',
      message: 'El servicio de validación no está disponible.'
    },
    { status: 503 }
  )));

  const result = await loginApi({ identificador: 'm.almeyda@cliente.cl', password: 'secreta' });

  expect(result.success).toBe(false);
  expect(result.reason).toBe('auth_unavailable');
  expect(result.statusHttp).toBe(503);
  expect(getSession().token).toBeNull();
});

it('inicia sesión de empleado mediante RRHH y guarda su sesión', async () => {
  const empleado = {
    tipo: 'empleado' as const,
    id_empleado: 1,
    nombre: 'Vendedor',
    nombre_completo: 'Vendedor LesGo',
    rut: '11.111.111-1',
    email: 'vendedor@lesgo.cl',
    estado: 'activo',
    acceso_modulo_ventas: true
  };
  const fetchMock = vi.fn().mockResolvedValue(Response.json({
    success: true,
    message: 'ok',
    token: 'payload.empleado',
    usuario: empleado
  }));
  vi.stubGlobal('fetch', fetchMock);

  const result = await loginEmpleadoApi({
    identificador: ' vendedor@lesgo.cl ',
    password: 'password123'
  });

  expect(result.success).toBe(true);
  expect(fetchMock).toHaveBeenCalledWith('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'vendedor@lesgo.cl', password: 'password123' })
  });
  expect(getSession().usuario?.tipo).toBe('empleado');
  expect(getSession().token).toBe('payload.empleado');
});

it('explica cuando RRHH deniega el acceso al módulo de Ventas', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(
    {
      success: false,
      code: 'VENTAS_ACCESS_DENIED',
      message: 'Tu cuenta RRHH no tiene acceso al módulo de Ventas.'
    },
    { status: 403 }
  )));

  const result = await loginEmpleadoApi({ identificador: 'sin-rol@lesgo.cl', password: 'secreta' });

  expect(result.success).toBe(false);
  expect(result.reason).toBe('access_denied');
  expect(getSession().token).toBeNull();
});

it('rechaza respuestas de cliente en el login reservado a empleados', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    success: true,
    message: 'ok',
    token: 'payload.cliente',
    usuario: {
      tipo: 'cliente',
      id_cliente: 1001,
      nombre: 'Cliente',
      nombre_completo: 'Cliente',
      rut: '17.291.844-3',
      email: 'cliente@lesgo.cl',
      estado: 'activo',
      acceso_modulo_ventas: false
    }
  })));

  const result = await loginEmpleadoApi({
    identificador: 'cliente@lesgo.cl',
    password: 'secreta'
  });

  expect(result.success).toBe(false);
  expect(getSession().token).toBeNull();
});
