import React from 'react';
import type { EstadoPedido } from '../services/pedidosApi';
import { ESTADO_META } from '../utils/orderFormat';

export const OrderStatusBadge: React.FC<{ estado: EstadoPedido }> = ({ estado }) => {
  // La API puede devolver estados fuera del union type (p. ej. 'Cancelado',
  // que llega sin mapear desde visualOrder). Sin este fallback la lectura de
  // .bg rompe toda la pantalla.
  const meta =
    (ESTADO_META as Record<string, { label: string; bg: string; color: string } | undefined>)[estado] ??
    { label: estado, bg: '#F1F5F9', color: '#475569' };
  return (
    <span className="order-status-badge" style={{ backgroundColor: meta.bg, color: meta.color }}>
      <span className="order-status-dot" />
      {meta.label}
    </span>
  );
};