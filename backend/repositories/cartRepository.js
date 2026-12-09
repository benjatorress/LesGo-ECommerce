import { AppError } from '../lib/errors.js';

// La BD no expone stock por producto; se usa un tope por línea en el carrito.
export const MAX_QUANTITY_PER_LINE = 99;

const LATEST_CART_FILTER = `
  SELECT id_carrito
  FROM ecommerce_ventas.ecom_carrito
  WHERE id_cliente = $1
  ORDER BY fecha_creacion DESC, id_carrito DESC
  LIMIT 1`;

const UPDATE_QUANTITY_SQL = `
  UPDATE ecommerce_ventas.ecom_detalle_carrito
  SET cantidad = $3
  WHERE id_producto = $2 AND id_carrito = (${LATEST_CART_FILTER})
  RETURNING id_detalle_car, id_producto, cantidad`;

const LATEST_CART_SQL = `
  SELECT id_carrito, fecha_creacion
  FROM ecommerce_ventas.ecom_carrito
  WHERE id_cliente = $1
  ORDER BY fecha_creacion DESC, id_carrito DESC
  LIMIT 1`;

const CLEAR_CART_SQL = `
  DELETE FROM ecommerce_ventas.ecom_detalle_carrito
  WHERE id_carrito = (${LATEST_CART_FILTER})
  RETURNING id_detalle_car`;

const CREATE_CART_SQL = `
  INSERT INTO ecommerce_ventas.ecom_carrito (id_cliente, fecha_creacion)
  VALUES ($1, NOW())
  RETURNING id_carrito`;

const UPSERT_LINE_SQL = `
  INSERT INTO ecommerce_ventas.ecom_detalle_carrito (id_carrito, id_producto, cantidad)
  VALUES ($1, $2, $3)
  ON CONFLICT (id_carrito, id_producto) DO UPDATE SET cantidad = EXCLUDED.cantidad
  RETURNING id_detalle_car, id_producto, cantidad`;

const DELETE_LINE_SQL = `
  DELETE FROM ecommerce_ventas.ecom_detalle_carrito
  WHERE id_carrito = $1 AND id_producto = $2
  RETURNING id_detalle_car`;

const CART_LINES_SQL = `
  SELECT d.id_detalle_car, d.id_producto, d.cantidad,
         p.sku, p.nombre_set, p.cant_piezas, p.activo AS producto_activo,
         cat.precio_venta,
         COALESCE(st.stock, 0) AS stock
  FROM ecommerce_ventas.ecom_detalle_carrito d
  LEFT JOIN inventario.inv_producto p ON p.id_producto = d.id_producto
  LEFT JOIN LATERAL (
    SELECT c.precio_venta
    FROM ecommerce_ventas.ecom_catalogo c
    WHERE c.id_producto = d.id_producto AND c.activo
    ORDER BY c.id_catalogo DESC
    LIMIT 1
  ) cat ON TRUE
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(sb.cantidad_disponible), 0) AS stock
    FROM inventario.inv_stock_bodega sb
    WHERE sb.id_producto = d.id_producto
  ) st ON TRUE
  WHERE d.id_carrito = $1
  ORDER BY d.id_detalle_car`;

/**
 * Convierte una fila de detalle de carrito al formato CartItem del frontend.
 * Devuelve null si el producto está inactivo o no tiene precio activo en el catálogo.
 */
export function mapCartLine(row) {
  if (row.producto_activo !== true || row.precio_venta === null || row.precio_venta === undefined) {
    return null;
  }
  const price = Number(row.precio_venta);
  if (!Number.isFinite(price) || price < 0) {
    return null;
  }
  return {
    id_detalle_car: row.id_detalle_car,
    quantity: row.cantidad,
    product: {
      id: String(row.id_producto),
      name: row.nombre_set,
      code: row.sku,
      price,
      formattedPrice: `$${price.toLocaleString('es-CL')}`,
      pieces: row.cant_piezas ?? 0,
      category: '',
      theme: '',
      age: '',
      image: '/product-placeholder.svg',
      stock: Number.isSafeInteger(Number(row.stock)) && Number(row.stock) >= 0
      ? Number(row.stock)
      : 0
    }
  };
}

export function createCartRepository(env = process.env, poolOverride = null) {
  if (env.DB_ACCESS_ENABLED !== 'true' || !env.DB_HOST) {
    return {
      mode: 'mock',
      async getByCustomer() {
        return { carrito: null, items: [], omitidos: [] };
      },
      async updateQuantity() {
        return null;
      },
      async clearByCustomer() {
        return 0;
      },
      async addItem() {
        return null;
      },
      async removeItem() {
        return 0;
      }
    };
  }
  
  let poolPromise;
  const getPool = async () => {
    if (poolOverride) return poolOverride;
    poolPromise ||= import('../config/db.js').then(module => module.pool);
    return poolPromise;
  };

  return {
    mode: env.DB_HOST ? 'postgres' : 'unconfigured',
    /** Actualiza la cantidad de un producto en el carrito más reciente del cliente. Devuelve null si no existe. */
    async updateQuantity(customerId, productId, quantity) {
      try {
        const pool = await getPool();
        const { rows } = await pool.query(UPDATE_QUANTITY_SQL, [customerId, productId, quantity]);
        return rows[0] || null;
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        // 22P02: el identificador no tiene el formato del tipo de la columna (no puede existir)
        if (error.code === '22P02') {
          return null;
        }
        console.error('Error actualizando el carrito:', error.code, error.message);
        throw new AppError(503, 'CART_UNAVAILABLE', 'No se pudo actualizar el carrito.');
      }
    },
    async getByCustomer(customerId) {
      try {
        const pool = await getPool();
        const cart = (await pool.query(LATEST_CART_SQL, [customerId])).rows[0];
        if (!cart) {
          return { carrito: null, items: [], omitidos: [] };
        }
        const { rows } = await pool.query(CART_LINES_SQL, [cart.id_carrito]);
        const items = [];
        const omitidos = [];
        for (const row of rows) {
          const item = mapCartLine(row);
          if (item) {
            items.push(item);
          } else {
            omitidos.push(row.id_detalle_car);
          }
        }
        return { carrito: cart, items, omitidos };
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        console.error('Error consultando el carrito:', error.code, error.message);
        throw new AppError(503, 'CART_UNAVAILABLE', 'No se pudo consultar el carrito.');
      }
    },
    /** Vacía el carrito más reciente del cliente. Devuelve la cantidad de líneas eliminadas. */
    async clearByCustomer(customerId) {
      try {
        const pool = await getPool();
        const { rows } = await pool.query(CLEAR_CART_SQL, [customerId]);
        return rows.length;
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        console.error('Error vaciando el carrito:', error.code, error.message);
        throw new AppError(503, 'CART_UNAVAILABLE', 'No se pudo vaciar el carrito.');
      }
    },
    /** Agrega o actualiza la cantidad de un producto en el carrito más reciente del cliente. */
    async addItem(customerId, productId, quantity) {
      try {
        const pool = await getPool();
        const cart = (await pool.query(LATEST_CART_SQL, [customerId])).rows[0];
        let cartId = cart ? cart.id_carrito : null;
        if (!cartId) {
          cartId = (await pool.query(CREATE_CART_SQL, [customerId])).rows[0].id_carrito;
        }
        const { rows } = await pool.query(UPSERT_LINE_SQL, [cartId, productId, quantity]);
        return rows[0] || null;
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if (error.code === '22P02') {
          return null;
        }
        console.error('Error agregando al carrito:', error.code, error.message);
        throw new AppError(503, 'CART_UNAVAILABLE', 'No se pudo agregar al carrito.');
      }
    },
    /** Elimina un producto del carrito más reciente del cliente. */
    async removeItem(customerId, productId) {
      try {
        const pool = await getPool();
        const cart = (await pool.query(LATEST_CART_SQL, [customerId])).rows[0];
        if (!cart) return 0;
        const { rows } = await pool.query(DELETE_LINE_SQL, [cart.id_carrito, productId]);
        return rows.length;
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if (error.code === '22P02') {
          return 0;
        }
        console.error('Error eliminando del carrito:', error.code, error.message);
        throw new AppError(503, 'CART_UNAVAILABLE', 'No se pudo eliminar del carrito.');
      }
    }
  };
}
