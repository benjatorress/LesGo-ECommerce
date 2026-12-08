import { useEffect, useRef } from 'react';
import './stock-modal.css';

export interface StockIssueLine {
  id_producto: string | number;
  nombre?: string;
  solicitado: number;
  reservado?: number;
  disponible: number | null;
}

interface Props {
  open: boolean;
  lineas: StockIssueLine[];
  onGoToCart: () => void;
}

/**
 * Modal bloqueante que explica el fallo de stock al cliente: pide revisar el
 * carrito porque el pedido no puede confirmarse con el detalle recibido.
 */
export function StockValidationModal({ open, lineas, onGoToCart }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onGoToCart();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [open, onGoToCart]);

  if (!open) return null;

  return (
    <div className="stock-modal-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="stock-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="stock-modal-title"
        tabIndex={-1}
      >
        <h2 id="stock-modal-title">No hay stock suficiente</h2>
        <p>Estos productos cambiaron mientras completabas tu compra:</p>
        <ul className="stock-modal-list">
          {lineas.map((linea) => (
            <li key={String(linea.id_producto)}>
              <strong>{linea.nombre ?? `Producto #${linea.id_producto}`}</strong>
              <span>
                Solicitaste {linea.solicitado}
                {linea.disponible !== null ? ` · disponible ${linea.disponible}` : ''}
              </span>
            </li>
          ))}
        </ul>
        <div className="stock-modal-actions">
          <button type="button" className="payment-action-btn" onClick={onGoToCart}>
            Volver al carrito
          </button>
        </div>
      </div>
    </div>
  );
}
