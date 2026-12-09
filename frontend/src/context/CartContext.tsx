import React, { createContext, useContext, useState, useEffect } from 'react';
import type { Product, CartItem } from '../data/products';
import {
  getSession,
  updateCarritoItemApi,
  addCarritoItemApi,
  removeCarritoItemApi,
  clearCarritoApi,
  getProductosApi
} from '../services/api';
import { MAX_QUANTITY_PER_LINE } from './cartConstants';

interface CartContextType {
  cartItems: CartItem[];
  addToCart: (product: Product, quantity?: number) => boolean;
  updateQuantity: (productId: string, delta: number) => void;
  removeItem: (productId: string) => void;
  clearCart: () => void;
  replaceCart: (items: CartItem[]) => void;
  mergeCart: (local: CartItem[], db: CartItem[]) => CartItem[];
  refreshCartStock: () => Promise<string[]>;
  cartIssues: string[];
  totalItems: number;
  toastMessage: string | null;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

const isValidCartItem = (item: CartItem): item is CartItem => {
  if (!item || typeof item !== 'object') return false;
  const p = item.product;
  if (!p || typeof p !== 'object') return false;
  if (typeof p.id !== 'string' || !p.id.trim()) return false;
  if (typeof p.name !== 'string' || !p.name.trim()) return false;
  if (typeof p.price !== 'number' || !Number.isFinite(p.price) || p.price < 0) return false;
  if (!Number.isSafeInteger(p.stock) || p.stock < 0) return false;
  if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_QUANTITY_PER_LINE) return false;
  return true;
};

const loadInitialCart = (): CartItem[] => {
  try {
    const saved = localStorage.getItem('lesgo_cart');
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidCartItem);
  } catch {
    return [];
  }
};

export const CartProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [cartItems, setCartItems] = useState<CartItem[]>(loadInitialCart);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [cartIssues, setCartIssues] = useState<string[]>([]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const showStockLimitMessage = (product: Product, currentQuantity: number) => {
    if (product.stock <= 0) {
      showToast('Este producto está agotado.');
      return;
    }
    if (currentQuantity > 0) {
      showToast(
        `Has alcanzado el máximo de unidades disponibles para este producto (${product.stock}). Ya tienes ${currentQuantity} en tu carrito.`
      );
      return;
    }
    showToast(
      `Solo hay ${product.stock} ${product.stock === 1 ? 'unidad disponible' : 'unidades disponibles'} de este producto.`
    );
  };

  useEffect(() => {
    try {
      localStorage.setItem('lesgo_cart', JSON.stringify(cartItems));
    } catch {
      // ignore
    }
  }, [cartItems]);

  const persistQuantity = (productId: string, quantity: number, previousQuantity: number) => {
    const token = getSession().token;
    if (!token) return;
    updateCarritoItemApi(token, productId, quantity).catch((error) => {
      console.warn('No se pudo guardar la cantidad del carrito:', error);
      setCartItems((prev) =>
        prev.map((item) =>
          item.product.id === productId ? { ...item, quantity: previousQuantity } : item
        )
      );
      const reason = error instanceof Error ? error.message : 'sin conexión con el servidor';
      showToast(`No se pudo guardar el cambio en tu carrito: ${reason}`);
    });
  };

  const persistAdd = (productId: string, quantity: number, restore: () => void) => {
    const token = getSession().token;
    if (!token) return;
    addCarritoItemApi(token, productId, quantity).catch((error) => {
      console.warn('No se pudo guardar el producto en el carrito:', error);
      restore();
      const reason = error instanceof Error ? error.message : 'sin conexión con el servidor';
      showToast(`No se pudo guardar el cambio en tu carrito: ${reason}`);
    });
  };

  const persistRemove = (productId: string) => {
    const token = getSession().token;
    if (!token) return;
    removeCarritoItemApi(token, productId).catch((error) => {
      console.warn('No se pudo eliminar del carrito:', error);
    });
  };

  const persistClear = () => {
    const token = getSession().token;
    if (!token) return;
    clearCarritoApi(token).catch((error) => {
      console.warn('No se pudo vaciar el carrito guardado:', error);
    });
  };

  const addToCart = (product: Product, quantity = 1) => {
    if (!Number.isInteger(quantity) || quantity < 1) {
      showToast('La cantidad debe ser de al menos 1 unidad.');
      return false;
    }
    if (product.stock <= 0) {
      showToast('Este producto está agotado.');
      return false;
    }
    const current = cartItems.find((item) => item.product.id === product.id);
    const newQuantity = (current?.quantity ?? 0) + quantity;
    if (newQuantity > product.stock || newQuantity > MAX_QUANTITY_PER_LINE) {
      showStockLimitMessage(product, current?.quantity ?? 0);
      return false;
    }

    const previous = current ? { quantity: current.quantity, saved: Boolean(current.saved) } : null;
    const restore = () => setCartItems((prev) => {
      if (!previous) {
        return prev.filter((item) => item.product.id !== product.id);
      }
      return prev.map((item) => (
        item.product.id === product.id
          ? { ...item, quantity: previous.quantity, saved: previous.saved }
          : item
      ));
    });

    if (current?.saved) {
      persistQuantity(product.id, newQuantity, current.quantity);
    } else {
      persistAdd(product.id, newQuantity, restore);
    }

    setCartItems((prev) => {
      const existing = prev.find((item) => item.product.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.product.id === product.id ? { ...item, quantity: newQuantity, saved: true } : item
        );
      }
      return [...prev, { product, quantity: newQuantity, saved: true }];
    });
    return true;
  };

  const updateQuantity = (productId: string, delta: number) => {
    const item = cartItems.find((i) => i.product.id === productId);
    if (!item) return;
    if (!Number.isInteger(delta) || delta === 0) return;

    const newQuantity = item.quantity + delta;
    if (newQuantity < 1) return;
    if (newQuantity > item.product.stock) {
      showStockLimitMessage(item.product, item.quantity);
      return;
    }
    if (newQuantity > MAX_QUANTITY_PER_LINE) {
      showToast(`El máximo por producto es ${MAX_QUANTITY_PER_LINE} unidades.`);
      return;
    }

    setCartItems((prev) =>
      prev.map((i) => (i.product.id === productId ? { ...i, quantity: newQuantity } : i))
    );
    if (item.saved) {
      persistQuantity(productId, newQuantity, item.quantity);
    }
  };

  const removeItem = (productId: string) => {
    setCartItems((prev) => prev.filter((item) => item.product.id !== productId));
    persistRemove(productId);
  };

  const clearCart = () => {
    setCartItems([]);
    persistClear();
  };

  const replaceCart = (items: CartItem[]) => {
    setCartItems(items.filter(isValidCartItem));
  };

  const mergeCart = (local: CartItem[], db: CartItem[]): CartItem[] => {
    const merged = new Map<string, CartItem>();
    const addOrMerge = (item: CartItem) => {
      const existing = merged.get(item.product.id);
      if (existing) {
        const maxQty = Math.max(existing.quantity, item.quantity);
        const cap = item.product.stock > 0 ? Math.min(item.product.stock, MAX_QUANTITY_PER_LINE) : maxQty;
        existing.quantity = Math.min(maxQty, cap);
      } else {
        merged.set(item.product.id, { ...item });
      }
    };
    db.forEach(addOrMerge);
    local.forEach(addOrMerge);
    return [...merged.values()];
  };

  const refreshCartStock = async (): Promise<string[]> => {
    const issues: string[] = [];
    try {
      const products = await getProductosApi();
      const byId = new Map(products.map((p) => [p.id, p]));

      setCartItems((prev) => {
        const next = prev.map((item) => {
          const fresh = byId.get(item.product.id);
          if (!fresh) {
            issues.push(`${item.product.name}: ya no está disponible.`);
            return { ...item, product: { ...item.product, stock: 0 } };
          }
          const updatedProduct = { ...item.product, price: fresh.price, stock: fresh.stock, formattedPrice: fresh.formattedPrice };
          let quantity = item.quantity;
          if (fresh.stock <= 0) {
            issues.push(`${item.product.name}: agotado.`);
          } else if (quantity > fresh.stock) {
            quantity = fresh.stock;
            issues.push(`${item.product.name}: ajustamos la cantidad a ${fresh.stock}.`);
          }
          if (quantity > MAX_QUANTITY_PER_LINE) {
            quantity = Math.min(quantity, MAX_QUANTITY_PER_LINE);
          }
          return { ...item, product: updatedProduct, quantity };
        });
        return next;
      });

      setCartIssues(issues);
      return issues;
    } catch {
      setCartIssues(['No se pudo verificar el stock. El servidor lo validará al confirmar.']);
      return ['No se pudo verificar el stock. El servidor lo validará al confirmar.'];
    }
  };

  const totalItems = cartItems.reduce((acc, item) => acc + item.quantity, 0);

  return (
    <CartContext.Provider
      value={{
        cartItems,
        addToCart,
        updateQuantity,
        removeItem,
        clearCart,
        replaceCart,
        mergeCart,
        refreshCartStock,
        cartIssues,
        totalItems,
        toastMessage
      }}
    >
      {children}
      {toastMessage && (
        <div
          style={{
            position: 'fixed',
            bottom: '20px',
            right: '20px',
            backgroundColor: '#ef4444',
            color: 'white',
            padding: '12px 24px',
            borderRadius: '8px',
            boxShadow: '0 4px 6px rgba(0,0,0,0.1)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
          role="alert"
          aria-live="assertive"
        >
          <span aria-hidden="true">⚠️</span> {toastMessage}
        </div>
      )}
    </CartContext.Provider>
  );
};

export const useCart = () => {
  const context = useContext(CartContext);
  if (!context) throw new Error('useCart debe usarse dentro de un CartProvider');
  return context;
};
