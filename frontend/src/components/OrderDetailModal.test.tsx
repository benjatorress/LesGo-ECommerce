// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { OrderDetailModal } from './OrderDetailModal';
import { getPedidoDetalleApi } from '../services/pedidosApi';
import type { EstadoReclamo, PedidoDetalle } from '../services/pedidosApi';

vi.mock('../services/pedidosApi', () => ({
  getPedidoDetalleApi: vi.fn(async () => ({
    id_pedido: 42, id_cliente: 1, fecha_pedido: '2026-11-20', monto_total: 1000,
    estado: 'enviada', total_items: 1, courier: null, numero_seguimiento: null,
    detalle: [], logistica: null, reclamos: [],
    seguimiento: [
      { clave: 'recibida', titulo: 'Orden recibida', descripcion: '', fecha: '2026-11-20T09:00:00.000Z', completado: true },
      { clave: 'pagada', titulo: 'Pago confirmado', descripcion: '', fecha: null, completado: true },
      { clave: 'enviada', titulo: 'Enviada', descripcion: '', fecha: null, completado: false },
      { clave: 'entregada', titulo: 'Entregada', descripcion: '', fecha: null, completado: false }
    ]
  })),
  crearReclamoApi: vi.fn()
}));

afterEach(cleanup);

describe('OrderDetailModal sin datos de Logística', () => {
  it('no promete seguimiento futuro si el pedido ya fue enviado', async () => {
    render(<OrderDetailModal idCliente={1} idPedido={42} onClose={() => {}} />);
    expect(await screen.findByText(/no pudimos obtener el seguimiento/i)).toBeTruthy();
  });

  it('un paso completado sin fecha dice Completado', async () => {
    render(<OrderDetailModal idCliente={1} idPedido={42} onClose={() => {}} />);
    expect(await screen.findAllByText('Completado')).not.toHaveLength(0);
  });

  // La API puede devolver un estado de reclamo fuera del union type; sin
  // fallback, la lectura de .bg tumba el modal entero.
  it('un reclamo con estado fuera del mapa no rompe el modal', async () => {
    vi.mocked(getPedidoDetalleApi).mockResolvedValueOnce({
      id_pedido: 42, id_cliente: 1, fecha_pedido: '2026-11-20', monto_total: 1000,
      estado: 'enviada', total_items: 1, courier: null, numero_seguimiento: null,
      detalle: [], logistica: null,
      seguimiento: [
        { clave: 'recibida', titulo: 'Orden recibida', descripcion: '', fecha: '2026-11-20T09:00:00.000Z', completado: true },
        { clave: 'pagada', titulo: 'Pago confirmado', descripcion: '', fecha: null, completado: true },
        { clave: 'enviada', titulo: 'Enviada', descripcion: '', fecha: null, completado: false },
        { clave: 'entregada', titulo: 'Entregada', descripcion: '', fecha: null, completado: false }
      ],
      reclamos: [{
        id_reclamo: 1, id_pedido: 42, id_cliente: 1, motivo: 'retraso_entrega',
        descripcion: 'Llegó tarde', estado: 'desconocido' as EstadoReclamo,
        fecha_creacion: '2026-11-21'
      }]
    } as PedidoDetalle);

    render(<OrderDetailModal idCliente={1} idPedido={42} onClose={() => {}} />);
    expect(await screen.findByText('Llegó tarde')).toBeTruthy();
  });
});
