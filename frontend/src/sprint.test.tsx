// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from './App';
import { CartProvider, useCart } from './context/CartContext';
import { PRODUCTS } from './data/products';
import { CheckoutView } from './components/CheckoutView';
import type { CrearPedidoPayload } from './services/checkoutContract';
import type { Usuario } from './services/api';

const testUser: Usuario = {
  tipo: 'cliente',
  id_cliente: 1,
  nombre: 'Cliente Demo',
  nombre_completo: 'Cliente Demo',
  rut: '11.111.111-1',
  email: 'cliente1@demo.cl',
  estado: 'activo',
  acceso_modulo_ventas: false
};

const product = { ...PRODUCTS[0], name: 'Producto actualizado desde Inventario', stock: 2 };
const mount = () => render(<CartProvider><App /></CartProvider>);
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/?view=catalog');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('muestra en español cuando se alcanza el máximo de unidades disponibles', () => {
  const limitedProduct = { ...PRODUCTS[0], stock: 1 };
  function CartValidationHarness() {
    const { addToCart, cartItems } = useCart();
    return (
      <>
        <button type="button" onClick={() => addToCart(limitedProduct)}>Agregar producto</button>
        <output>{cartItems[0]?.quantity ?? 0}</output>
      </>
    );
  }

  render(<CartProvider><CartValidationHarness /></CartProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Agregar producto' }));
  fireEvent.click(screen.getByRole('button', { name: 'Agregar producto' }));

  expect(screen.getByRole('alert').textContent).toContain(
    'Has alcanzado el máximo de unidades disponibles para este producto (1).'
  );
  expect(screen.getByText('1')).toBeTruthy();
});

it('catálogo real: muestra los productos que devuelve el backend', async () => {
  const apiProducts = [
    { ...PRODUCTS[0], id: '1', name: 'Downtown', inventorySource: 'postgres' as const },
    { ...PRODUCTS[1], id: '2', name: 'The City Tower', inventorySource: 'postgres' as const }
  ];
  const fetchMock = vi.fn().mockResolvedValue(
    Response.json({ success: true, productos: apiProducts })
  );
  vi.stubGlobal('fetch', fetchMock);
  mount();

  await screen.findByTitle('Downtown');
  expect(screen.getByTitle('The City Tower')).toBeTruthy();
  expect(screen.queryByRole('note')).toBeNull();
  expect(fetchMock).toHaveBeenCalled();
});

function completeShippingForm() {
  fireEvent.change(screen.getByLabelText('Dirección de entrega'), { target: { value: 'Av. Demo 123' } });
  fireEvent.change(screen.getByLabelText('Comuna'), { target: { value: 'Santiago' } });
  fireEvent.change(screen.getByLabelText('Ciudad'), { target: { value: 'Santiago' } });
  fireEvent.change(screen.getByLabelText('Teléfono de contacto'), { target: { value: '912345678' } });
  fireEvent.change(screen.getByLabelText('RUT de facturación'), { target: { value: '12.345.678-5' } });
}

describe('detalle por ID y navegación', () => {
  it('abre desde catálogo, muestra carga, recupera detalle, añade carrito y permite atrás/adelante', async () => {
    let resolveDetail: (value: Response) => void = () => {};
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/productos/')) {
        return new Promise<Response>(resolve => { resolveDetail = resolve; });
      }
      return Promise.resolve(Response.json({ success: true, productos: [PRODUCTS[0]] }));
    });
    localStorage.setItem('lesgo_auth_token', 'token-cliente');
    localStorage.setItem('lesgo_auth_user', JSON.stringify(testUser));
    vi.stubGlobal('fetch', fetchMock);
    mount();
    fireEvent.click(await screen.findByTitle(PRODUCTS[0].name));
    expect(screen.getByRole('status').textContent).toContain('Cargando');
    expect(window.location.search).toContain(`producto=${product.id}`);
    resolveDetail(Response.json({ success: true, producto: product }));
    expect(await screen.findByRole('heading', { name: product.name })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Añadir al Carrito' }));
    await waitFor(() => {
      const cart = JSON.parse(localStorage.getItem('lesgo_cart') || '[]');
      expect(cart[0].product.name).toBe(product.name);
    });
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    window.history.forward();
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Cargando'));
    resolveDetail(Response.json({ success: true, producto: product }));
    expect(await screen.findByRole('heading', { name: product.name })).toBeTruthy();
  });

  it.each([404, 503])('enlace directo: muestra error %s sin usar datos locales', async status => {
    window.history.replaceState({}, '', '/?producto=missing');
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      const response = url.includes('/productos/')
        ? new Response(null, { status })
        : Response.json({ success: true, productos: [] });
      return Promise.resolve(response);
    }));
    mount();
    expect((await screen.findByRole('alert')).textContent).toContain(status === 404 ? 'no encontrado' : 'No se pudo cargar');
    expect(screen.queryByRole('button', { name: 'Añadir al Carrito' })).toBeNull();
  });
});

it('carrito → checkout: resumen actual, formulario y confirmación sin pago ni pérdida de carrito', async () => {
  localStorage.setItem('lesgo_cart', JSON.stringify([{ product, quantity: 2 }]));
  localStorage.setItem('lesgo_auth_token', 'token-cliente');
  localStorage.setItem('lesgo_auth_user', JSON.stringify(testUser));
  window.history.replaceState({}, '', '/?view=cart');
  const fetchMock = vi.fn((url: string) => {
    if (String(url).includes('/productos')) return Promise.resolve(Response.json({ success: true, productos: [product] }));
    if (String(url).includes('/crm/intencion-compra')) return Promise.resolve(Response.json({ success: true, intention: { id: 'intention_test_1', status: 'registrado' } }));
    if (String(url).includes('/pedidos')) return Promise.resolve(Response.json({ success: false, message: 'Error de confirmación simulado' }, { status: 400 }));
    return Promise.resolve(Response.json({}));
  });
  vi.stubGlobal('fetch', fetchMock);
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar pedido' }));
  expect(screen.getByRole('heading', { name: 'Checkout' })).toBeTruthy();
  expect(screen.getByLabelText('Resumen final de la orden').textContent).toContain('2 × $89.990 = $179.980');
  const paymentMethod = screen.getByLabelText('Método de pago');
  expect(paymentMethod.getAttribute('aria-describedby')).toBe('checkout-payment-note');
  expect(screen.getByText('Serás redirigido a Stripe para completar el pago de forma segura.')).toBeTruthy();
  fireEvent.change(paymentMethod, { target: { value: 'transferencia' } });
  expect(screen.queryByText('Serás redirigido a Stripe para completar el pago de forma segura.')).toBeNull();
  fireEvent.change(paymentMethod, { target: { value: 'tarjeta' } });
  completeShippingForm();
  fireEvent.click(screen.getByRole('button', { name: 'Pagar con tarjeta' }));
  expect((await screen.findByRole('status')).textContent).toContain('Error de confirmación simulado');
  expect(JSON.parse(localStorage.getItem('lesgo_cart') || '[]')[0].quantity).toBe(2);
  fireEvent.click(screen.getByRole('button', { name: 'Volver al carrito' }));
  expect(screen.getByRole('heading', { name: 'Carrito' })).toBeTruthy();
});

it('checkout muestra la imagen de cada producto y utiliza un marcador si falta o falla', () => {
  const products = [
    { ...PRODUCTS[0], image: '/products/item1_city.jpg' },
    { ...PRODUCTS[1], image: '/products/item2_starwars.jpg' },
    { ...PRODUCTS[2], image: '' }
  ];
  localStorage.setItem('lesgo_cart', JSON.stringify(products.map(item => ({ product: item, quantity: 1 }))));

  render(
    <CartProvider>
      <CheckoutView onBack={() => {}} currentUser={testUser} />
    </CartProvider>
  );

  for (const item of products) {
    const row = screen.getByText(item.name).closest('.checkout-summary-item');
    expect(row).not.toBeNull();
    const image = within(row as HTMLElement).getByRole('presentation');
    expect(image.getAttribute('src')).toBe(item.image || '/product-placeholder.svg');
  }

  const firstRow = screen.getByText(products[0].name).closest('.checkout-summary-item') as HTMLElement;
  const firstImage = within(firstRow).getByRole('presentation');
  fireEvent.error(firstImage);
  expect(firstImage.getAttribute('src')).toBe('/product-placeholder.svg');
});

it('callback del checkout: payload sin precio/cliente, clave de idempotencia y fallo conserva carrito', async () => {
  localStorage.setItem('lesgo_cart', JSON.stringify([{ product, quantity: 2 }]));
  const confirm = vi.fn<(payload: CrearPedidoPayload, idempotencyKey: string) => Promise<void>>(async () => {
    throw new Error('Error de confirmación simulado');
  });
  render(
    <CartProvider>
      <CheckoutView onBack={() => {}} onConfirm={confirm} currentUser={testUser} />
    </CartProvider>
  );
  completeShippingForm();
  fireEvent.click(screen.getByRole('button', { name: 'Pagar con tarjeta' }));

  expect((await screen.findByRole('status')).textContent).toContain('Error de confirmación simulado');
  const [payload, idempotencyKey] = confirm.mock.calls[0];
  expect(payload).toEqual({
    items: [{ id_producto: product.id, cantidad: 2 }],
    envio: {
      rut: '12.345.678-5',
      direccion_entrega: 'Av. Demo 123',
      comuna_entrega: 'Santiago',
      ciudad_entrega: 'Santiago',
      telefono_contacto: '+56912345678'
    },
    metodo_pago: 'tarjeta',
    observaciones: ''
  });
  expect(idempotencyKey).toMatch(/^[a-zA-Z0-9_-]{8,128}$/);
  expect(JSON.parse(localStorage.getItem('lesgo_cart') || '[]')[0].quantity).toBe(2);
});
