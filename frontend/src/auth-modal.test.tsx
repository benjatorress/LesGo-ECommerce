// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthModal } from './components/AuthModal';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const usuario = {
  tipo: 'cliente',
  id_cliente: 1001,
  nombre: 'Martín Almeyda',
  nombre_completo: 'Martín Almeyda',
  rut: '17.291.844-3',
  email: 'm.almeyda@cliente.cl',
  estado: 'activo',
  acceso_modulo_ventas: false
};

it('inicia sesión con correo/RUT y contraseña', async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({
    success: true,
    message: 'ok',
    token: 'payload.firma',
    usuario
  }));
  vi.stubGlobal('fetch', fetchMock);
  const onLoginSuccess = vi.fn();

  render(<AuthModal onClose={() => {}} onLoginSuccess={onLoginSuccess} />);

  fireEvent.change(screen.getByLabelText(/correo o rut/i), {
    target: { value: '17.291.844-3' }
  });
  fireEvent.change(screen.getByLabelText(/contraseña/i), {
    target: { value: 'secreta' }
  });
  fireEvent.click(screen.getByRole('button', { name: /entrar a lesgo/i }));

  await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/auth/login-cliente',
    expect.objectContaining({
      body: JSON.stringify({ identificador: '17.291.844-3', password: 'secreta' })
    })
  );
});

it('permite elegir el login de empleados y envía las credenciales al backend RRHH', async () => {
  const empleado = {
    ...usuario,
    tipo: 'empleado',
    id_empleado: 1,
    email: 'vendedor@lesgo.cl',
    acceso_modulo_ventas: true
  };
  const fetchMock = vi.fn().mockResolvedValue(Response.json({
    success: true,
    message: 'ok',
    token: 'payload.empleado',
    usuario: empleado
  }));
  vi.stubGlobal('fetch', fetchMock);
  const onLoginSuccess = vi.fn();

  render(<AuthModal onClose={() => {}} onLoginSuccess={onLoginSuccess} />);
  fireEvent.click(screen.getByRole('button', { name: 'Empleados' }));
  fireEvent.change(screen.getByLabelText(/usuario rrhh/i), {
    target: { value: ' vendedor@lesgo.cl ' }
  });
  fireEvent.change(screen.getByLabelText(/contraseña/i), {
    target: { value: 'password123' }
  });
  fireEvent.click(screen.getByRole('button', { name: /entrar al erp/i }));

  await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledWith(empleado, 'payload.empleado'));
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/auth/login',
    expect.objectContaining({
      body: JSON.stringify({ username: 'vendedor@lesgo.cl', password: 'password123' })
    })
  );
});

it('muestra un mensaje genérico cuando las credenciales son inválidas', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(
    {
      success: false,
      message: 'Correo, RUT o contraseña incorrectos.',
      reason: 'invalid_credentials'
    },
    { status: 401 }
  )));

  render(<AuthModal onClose={() => {}} />);

  fireEvent.change(screen.getByLabelText(/correo o rut/i), {
    target: { value: 'm.almeyda@cliente.cl' }
  });
  fireEvent.change(screen.getByLabelText(/contraseña/i), {
    target: { value: 'mala' }
  });
  fireEvent.click(screen.getByRole('button', { name: /entrar a lesgo/i }));

  expect(await screen.findByText(/correo, rut o contraseña incorrectos/i)).toBeTruthy();
});
