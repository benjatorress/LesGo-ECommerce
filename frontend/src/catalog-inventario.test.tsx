// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { App } from './App';
import { CartProvider } from './context/CartContext';
import { PRODUCTS } from './data/products';

const mount = () => render(<CartProvider><App /></CartProvider>);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/?view=catalog');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('muestra los agotados y solo permite agregar los que tienen stock', async () => {
  const agotado = { ...PRODUCTS[0], id: '10', name: 'Set sin stock', stock: 0, inventorySource: 'http' as const };
  const disponible = { ...PRODUCTS[1], id: '11', name: 'Set con stock', stock: 3, inventorySource: 'http' as const };
  const fetchMock = vi.fn().mockResolvedValue(
    Response.json({ success: true, productos: [agotado, disponible] })
  );
  vi.stubGlobal('fetch', fetchMock);

  mount();

  expect(await screen.findByTitle('Set sin stock')).toBeTruthy();
  expect(screen.getByTitle('Set con stock')).toBeTruthy();
  expect(screen.getByText('Agotado')).toBeTruthy();
  expect(screen.getAllByTitle('Añadir al carrito')).toHaveLength(1);
  expect(fetchMock).toHaveBeenCalled();
});

it('si Inventario falla, vacía la lista y muestra el error sin fixtures', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));

  mount();

  const alerta = await screen.findByRole('alert');
  expect(alerta.textContent).toContain('No se pudo consultar Inventario');
  expect(screen.queryByTitle(PRODUCTS[0].name)).toBeNull();
});

it('si la consulta se aborta por timeout, muestra el error', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(
    new DOMException('The operation was aborted.', 'AbortError')
  ));

  mount();

  const alerta = await screen.findByRole('alert');
  expect(alerta.textContent).toContain('No se pudo consultar Inventario');
});
