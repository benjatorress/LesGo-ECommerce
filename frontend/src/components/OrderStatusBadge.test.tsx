// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { OrderStatusBadge } from './OrderStatusBadge';
import type { EstadoPedido } from '../services/pedidosApi';

afterEach(cleanup);

describe('OrderStatusBadge', () => {
  it('muestra la meta conocida del estado', () => {
    render(<OrderStatusBadge estado="pagada" />);
    expect(screen.getByText('Pagada')).toBeTruthy();
  });

  // La API puede devolver estados fuera del union type (p. ej. 'Cancelado',
  // que hoy llega sin mapear desde visualOrder). La UI no debe romperse.
  it('muestra el estado crudo cuando no está en el mapa', () => {
    render(<OrderStatusBadge estado={'Cancelado' as EstadoPedido} />);
    expect(screen.getByText('Cancelado')).toBeTruthy();
  });
});
