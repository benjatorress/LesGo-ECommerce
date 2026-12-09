// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ProductDetailModal } from './components/ProductDetailModal';
import { PRODUCTS } from './data/products';

afterEach(cleanup);

const renderModal = (age: string) => render(
  <ProductDetailModal
    product={{ ...PRODUCTS[0], age }}
    onClose={() => {}}
    onAddToCart={() => true}
  />
);

it('oculta la edad cuando Inventario no la entrega', () => {
  renderModal('');
  expect(screen.queryByText('Edad')).toBeNull();
});

it('muestra la edad cuando existe', () => {
  renderModal('7-12');
  expect(screen.getByText('Edad')).toBeTruthy();
});
