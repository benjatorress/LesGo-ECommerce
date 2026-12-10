// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';
import { CartProvider } from './context/CartContext';
import { OrderStatusBadge } from './components/OrderStatusBadge';
import { PRODUCTS } from './data/products';

const product = { ...PRODUCTS[0], name: 'Set de prueba', price: 89990, stock: 5 };

const json = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));

const carritoGuardado = {
  success: true,
  carrito: { id_carrito: 7, fecha_creacion: '2026-11-14T10:00:00.000Z' },
  items: [{ product, quantity: 2, saved: true }],
  omitidos: []
};

const pagoCanceladoRespuesta = { success: true, estado: 'cancelada', liberada: true };

const MENSAJE_CANCELADO = 'Pago cancelado. Tu carrito se conserva.';

/** Deja al usuario como cliente autenticado (el carrito se hidrata desde localStorage). */
function iniciarSesionCliente() {
  localStorage.setItem('lesgo_auth_token', 'token-cliente');
  localStorage.setItem('lesgo_auth_user', JSON.stringify({
    tipo: 'cliente',
    id_cliente: 1,
    nombre: 'Valentina',
    nombre_completo: 'Valentina Soto',
    rut: '20.345.678-6',
    email: 'cliente@lesgo.cl',
    estado: 'activo',
    acceso_modulo_ventas: false
  }));
}

/** Simula la vuelta desde Stripe: la `cancel_url` apunta a `/?view=checkout&pago=cancelado&session_id=...`. */
function montarRetorno(url: string) {
  iniciarSesionCliente();
  localStorage.setItem('lesgo_cart', JSON.stringify([{ product, quantity: 2 }]));
  window.history.replaceState({}, '', url);
  render(<CartProvider><App /></CartProvider>);
}

const llamadasCancelar = (
  fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>
) => fetchMock.mock.calls.filter(
  ([url, init]) => String(url).includes('/cancel') && init?.method === 'POST'
);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('retorno desde Stripe con pago cancelado', () => {
  it('muestra el mensaje, cancela el pedido y limpia el query', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url, init) => {
      if (url.endsWith('/api/carrito') && (init?.method ?? 'GET') === 'GET') return json(carritoGuardado);
      if (url.includes('/api/pagos/stripe/session/cs_test_123/cancel') && init?.method === 'POST') {
        return json(pagoCanceladoRespuesta);
      }
      return json({ success: false, message: `fetch inesperado: ${url}` }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    montarRetorno('/?view=checkout&pago=cancelado&session_id=cs_test_123');

    expect((await screen.findByText(MENSAJE_CANCELADO)).textContent).toContain(MENSAJE_CANCELADO);

    await waitFor(() => expect(llamadasCancelar(fetchMock)).toHaveLength(1));
    expect(String(llamadasCancelar(fetchMock)[0][0])).toContain('/api/pagos/stripe/session/cs_test_123/cancel');

    // El query se limpia para que un remount no repita el efecto.
    expect(window.location.search).not.toContain('pago=cancelado');
    expect(window.location.search).not.toContain('session_id');
  });

  it('sin session_id muestra el mensaje pero no llama al backend de cancelación', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url, init) => {
      if (url.endsWith('/api/carrito') && (init?.method ?? 'GET') === 'GET') return json(carritoGuardado);
      return json({ success: false, message: `fetch inesperado: ${url}` }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    montarRetorno('/?view=checkout&pago=cancelado');

    expect((await screen.findByText(MENSAJE_CANCELADO)).textContent).toContain(MENSAJE_CANCELADO);
    expect(llamadasCancelar(fetchMock)).toHaveLength(0);
  });

  it('un remount no repite la cancelación', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url, init) => {
      if (url.endsWith('/api/carrito') && (init?.method ?? 'GET') === 'GET') return json(carritoGuardado);
      if (url.includes('/cancel') && init?.method === 'POST') return json(pagoCanceladoRespuesta);
      return json({ success: false, message: `fetch inesperado: ${url}` }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    montarRetorno('/?view=checkout&pago=cancelado&session_id=cs_test_123');
    await waitFor(() => expect(llamadasCancelar(fetchMock)).toHaveLength(1));

    cleanup();
    // El query ya quedó limpio: el segundo montaje no vuelve a cancelar.
    render(<CartProvider><App /></CartProvider>);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Pagar con tarjeta' })).toBeTruthy());
    expect(llamadasCancelar(fetchMock)).toHaveLength(1);
  });

  it('si la cancelación falla no rompe el checkout', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url, init) => {
      if (url.endsWith('/api/carrito') && (init?.method ?? 'GET') === 'GET') return json(carritoGuardado);
      if (url.includes('/cancel') && init?.method === 'POST') {
        return json({ success: false, message: 'Inventario caído' }, 500);
      }
      return json({ success: false, message: `fetch inesperado: ${url}` }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    montarRetorno('/?view=checkout&pago=cancelado&session_id=cs_test_123');

    expect((await screen.findByText(MENSAJE_CANCELADO)).textContent).toContain(MENSAJE_CANCELADO);
    await waitFor(() => expect(llamadasCancelar(fetchMock)).toHaveLength(1));
    // La UI sigue operativa aunque la cancelación remota falle.
    expect(screen.getByRole('button', { name: 'Pagar con tarjeta' })).toBeTruthy();
  });

  it('el badge de un pedido cancelado muestra "Cancelada"', () => {
    render(<OrderStatusBadge estado="cancelada" />);
    expect(screen.getByText('Cancelada')).toBeTruthy();
  });
});