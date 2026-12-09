// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CartProvider, useCart } from './context/CartContext';
import { PRODUCTS } from './data/products';

const Harness = () => {
  const { cartItems, addToCart } = useCart();
  return (
    <div>
      <span data-testid="count">{cartItems.length}</span>
      <button type="button" onClick={() => addToCart(PRODUCTS[0])}>agregar</button>
    </div>
  );
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('lesgo_auth_token', 'token-de-prueba');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('revierte el alta optimista si el backend rechaza el ítem', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
    Response.json(
      { success: false, code: 'INVENTORY_UNAVAILABLE', message: 'No se pudo validar el stock.' },
      { status: 503 }
    )
  ));

  render(<CartProvider><Harness /></CartProvider>);
  fireEvent.click(screen.getByText('agregar'));

  expect(screen.getByTestId('count').textContent).toBe('1'); // alta optimista
  const alerta = await screen.findByRole('alert');
  expect(alerta.textContent).toContain('No se pudo guardar el cambio en tu carrito');
  await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('0'));
});
