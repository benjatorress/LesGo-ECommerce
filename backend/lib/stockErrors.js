import { AppError } from './errors.js';

/**
 * Arma el error 409 `STOCK_UNAVAILABLE` con detalle por línea. El detalle nace
 * de la reserva (o del pre-chequeo); cuando no trae `disponible`, se enriquece
 * con una lectura del catálogo antes de responder.
 */
export function stockUnavailable(lineas, nombres = new Map()) {
  return new AppError(
    409,
    'STOCK_UNAVAILABLE',
    'No hay stock suficiente para completar el pedido.',
    {
      lineas: lineas.map((linea) => ({
        id_producto: linea.id_producto,
        nombre: nombres.get(String(linea.id_producto)) ?? `Producto #${linea.id_producto}`,
        solicitado: Number(linea.solicitado ?? linea.cantidad),
        reservado: Number(linea.reservado ?? 0),
        disponible: linea.disponible ?? null
      }))
    }
  );
}

/**
 * Enriquece el error de stock con el stock disponible actual (best-effort):
 * si el error no trae detalle o una línea sin `disponible`, consulta el catálogo.
 */
export async function enriquecerStock(error, lineas, nombres, inventory) {
  const origen = error.details?.lineas?.length ? error.details.lineas : lineas;
  const detalle = await Promise.all(origen.map(async (linea) => {
    let disponible = linea.disponible ?? null;
    if (disponible === null) {
      try {
        disponible = (await inventory.get(String(linea.id_producto))).stock;
      } catch {
        disponible = null;
      }
    }
    return { ...linea, disponible };
  }));
  return stockUnavailable(detalle, nombres);
}
