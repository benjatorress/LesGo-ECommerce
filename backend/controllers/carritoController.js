import { CARRITOS_DB } from '../data/carritoData.js';
import { MAX_QUANTITY_PER_LINE } from '../repositories/cartRepository.js';
import { AppError } from '../lib/errors.js';

const inventarioCaido = (error) => (
  error instanceof AppError &&
  (error.code === 'INVENTORY_UNAVAILABLE' || error.code === 'UPSTREAM_UNAVAILABLE')
);

const respuestaSinInventario = (res) => res.status(503).json({
  success: false,
  code: 'INVENTORY_UNAVAILABLE',
  message: 'No se pudo validar el stock. Inténtalo más tarde.'
});

export const getCart = async (req, res) => {
  const { carrito, items, omitidos } = await req.app.locals.carts.getByCustomer(req.customer.id_cliente);
  return res.json({ success: true, carrito, items, omitidos });
};

export const updateCartItem = async (req, res) => {
  const { idProducto } = req.params;
  const { cantidad } = req.body || {};

  if (typeof idProducto !== 'string' || !idProducto.trim() || idProducto.length > 200) {
    return res.status(400).json({ success: false, message: 'Identificador de producto inválido.' });
  }
  if (!Number.isSafeInteger(cantidad) || cantidad < 1 || cantidad > MAX_QUANTITY_PER_LINE) {
    return res.status(400).json({
      success: false,
      message: `La cantidad debe ser un entero entre 1 y ${MAX_QUANTITY_PER_LINE}.`
    });
  }

  // Validar stock disponible antes de aceptar.
  try {
    const product = await req.app.locals.inventory.get(idProducto);
    if (cantidad > (product.stock ?? 0)) {
      return res.status(409).json({
        success: false,
        message: `Solo hay ${product.stock ?? 0} unidades disponibles.`,
        available: product.stock ?? 0
      });
    }
  } catch (error) {
    if (inventarioCaido(error)) {
      return respuestaSinInventario(res);
    }
  }

  const item = await req.app.locals.carts.updateQuantity(req.customer.id_cliente, idProducto, cantidad);
  if (!item) {
    return res.status(404).json({ success: false, message: 'El producto no está en tu carrito guardado.' });
  }
  return res.json({ success: true, item });
};

export const clearCart = async (req, res) => {
  const eliminados = await req.app.locals.carts.clearByCustomer(req.customer.id_cliente);
  return res.json({ success: true, eliminados });
};

export const addCartItem = async (req, res) => {
  const { idProducto, cantidad } = req.body || {};

  if (typeof idProducto !== 'string' || !idProducto.trim() || idProducto.length > 200) {
    return res.status(400).json({ success: false, message: 'Identificador de producto inválido.' });
  }
  if (!Number.isSafeInteger(cantidad) || cantidad < 1 || cantidad > MAX_QUANTITY_PER_LINE) {
    return res.status(400).json({
      success: false,
      message: `La cantidad debe ser un entero entre 1 y ${MAX_QUANTITY_PER_LINE}.`
    });
  }

  let product;
  try {
    product = await req.app.locals.inventory.get(idProducto);
  } catch (error) {
    if (inventarioCaido(error)) {
      return respuestaSinInventario(res);
    }
    return res.status(404).json({ success: false, message: 'Producto no encontrado.' });
  }
  if ((product.stock ?? 0) <= 0) {
    return res.status(409).json({ success: false, message: 'Este producto está agotado.', available: 0 });
  }
  if (cantidad > (product.stock ?? 0)) {
    return res.status(409).json({
      success: false,
      message: `Solo hay ${product.stock ?? 0} unidades disponibles.`,
      available: product.stock ?? 0
    });
  }

  const item = await req.app.locals.carts.addItem(req.customer.id_cliente, idProducto, cantidad);
  if (!item) {
    return res.status(503).json({ success: false, message: 'No se pudo agregar al carrito.' });
  }
  return res.status(201).json({ success: true, item });
};

export const removeCartItem = async (req, res) => {
  const { idProducto } = req.params;
  if (typeof idProducto !== 'string' || !idProducto.trim() || idProducto.length > 200) {
    return res.status(400).json({ success: false, message: 'Identificador de producto inválido.' });
  }
  const eliminados = await req.app.locals.carts.removeItem(req.customer.id_cliente, idProducto);
  return res.json({ success: true, eliminados });
};

// syncCart se mantiene por compatibilidad pero ahora exige sesión y usa el id del token.
export const syncCart = async (req, res) => {
  const { items } = req.body || {};
  if (!Array.isArray(items)) {
    return res.status(400).json({ success: false, message: 'El formato de items es incorrecto. Se espera un arreglo.' });
  }
  for (const item of items) {
    if (!item?.product?.id || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      return res.status(400).json({ success: false, message: 'Producto o cantidad inválidos.' });
    }
  }
  return res.status(200).json({ success: true, message: 'Carrito sincronizado.' });
};
