// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { getSession, loginApi } from './api';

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
