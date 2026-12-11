import { useCallback, useEffect, useState } from 'react';
import { Navbar } from './components/Navbar';
import { HomeView } from './components/HomeView';
import { CatalogView } from './components/CatalogView';
import { CartView } from './components/CartView';
import { AboutView } from './components/AboutView';
import { ContactView } from './components/ContactView';
import { ProductDetailLoader } from './components/ProductDetailLoader';
import { CheckoutView } from './components/CheckoutView';
import { CheckoutSuccessView } from './components/CheckoutSuccessView';
import { useNavigation } from './services/navigation';
import { AuthModal } from './components/AuthModal';
import { InfoModal } from './components/InfoModal';
import { PostulacionModal } from './components/PostulacionModal';
import { VentasModal } from './components/VentasModal';
import type { Product } from './data/products';
import { getSession, clearSession, getCarritoApi, addCarritoItemApi, loginWithRrhhSessionApi, type Usuario } from './services/api';
import { crearPedidoApi } from './services/pedidosApi';
import { crearSesionPagoApi, redirigirAStripe } from './services/pagosApi';
import { registrarIntencionCompraApi } from './services/crmIntentionApi';
import type { CrearPedidoPayload } from './services/checkoutContract';
import { useCart } from './context/CartContext.tsx';
import { OrdersView } from './components/OrdersView';
import './App.css';

export function App() {
  const { view: currentView, productId, navigate: setCurrentView, closeProduct } = useNavigation();
  const [selectedCatalogCategory, setSelectedCatalogCategory] = useState<string>('all');
  const [authModal, setAuthModal] = useState<'login' | null>(null);
  const [infoModal, setInfoModal] = useState<'nosotros' | 'contacto' | null>(null);
  const [applicationModalOpen, setApplicationModalOpen] = useState(false);
  const [ventasModalOpen, setVentasModalOpen] = useState(false);
  const [notification, setNotification] = useState<string | null>(null);
  const [pendingCartAction, setPendingCartAction] = useState<{
    product?: Product;
    quantity: number;
    mode: 'add' | 'buyNow' | 'checkout';
  } | null>(null);

  // Estado de usuario autenticado (cargado de LocalStorage si existe)
  const [currentUser, setCurrentUser] = useState<Usuario | null>(() => getSession().usuario);

  const showNotification = useCallback((msg: string) => {
    setNotification(msg);
    setTimeout(() => {
      setNotification(null);
    }, 3200);
  }, []);

  useEffect(() => {
    const match = window.location.hash.match(/^#token=(.+)$/);
    if (!match) return;

    const accessToken = decodeURIComponent(match[1]);
    window.history.replaceState({}, '', window.location.pathname + window.location.search);
    void loginWithRrhhSessionApi(accessToken).then((result) => {
      if (result.success && result.usuario) {
        setCurrentUser(result.usuario);
        setVentasModalOpen(true);
        showNotification(`¡Bienvenido(a) ${result.usuario.nombre}! Panel de empleado abierto.`);
      } else {
        clearSession();
        setCurrentUser(null);
        showNotification(result.message);
      }
    });
  }, [showNotification]);

  const { cartItems, totalItems, addToCart, updateQuantity, removeItem, replaceCart, mergeCart, clearCart } = useCart();

  // Los clientes autenticados ven el carrito guardado en la base de datos
  const customerId = currentUser?.tipo === 'cliente' ? currentUser.id_cliente : undefined;
  useEffect(() => {
    const token = getSession().token;
    if (customerId === undefined || !token) return;
    const controller = new AbortController();
    getCarritoApi(token, controller.signal)
      .then((dbItems) => {
        const local = JSON.parse(localStorage.getItem('lesgo_cart') || '[]');
        const merged = mergeCart(Array.isArray(local) ? local : [], dbItems);
        replaceCart(merged);
        // Persist the merged cart so it survives future loads.
        const t = getSession().token;
        if (t) {
          merged.forEach((item) => {
            addCarritoItemApi(t, item.product.id, item.quantity).catch(() => {});
          });
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        const msg = error instanceof Error ? error.message : '';
        if (msg.includes('401') || msg.includes('HTTP 401')) {
          clearSession();
          setCurrentUser(null);
          setAuthModal('login');
          showNotification('Tu sesión expiró. Inicia sesión nuevamente.');
          return;
        }
        console.warn('No se pudo cargar el carrito guardado:', error);
        showNotification('No se pudo cargar tu carrito guardado.');
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  const handleLoginSuccess = (usuario: Usuario, token?: string) => {
    setCurrentUser(usuario);
    if (usuario.tipo === 'empleado') {
      showNotification(`¡Bienvenido(a) ${usuario.nombre}! Acceso habilitado a las métricas de Ventas.`);
      setPendingCartAction(null);
      return;
    }
    showNotification(`¡Bienvenido(a) ${usuario.nombre}! Has iniciado sesión en la tienda LesGo.`);

    // Orquestación: cargar carrito BD, fusionar con el local, persistir y reproducir la acción pendiente.
    const t = token || getSession().token;
    const pending = pendingCartAction;
    setPendingCartAction(null);
    if (!t) return;
    getCarritoApi(t)
      .then((dbItems) => {
        const local = JSON.parse(localStorage.getItem('lesgo_cart') || '[]');
        const merged = mergeCart(Array.isArray(local) ? local : [], dbItems);
        replaceCart(merged);
        merged.forEach((item) => {
          addCarritoItemApi(t, item.product.id, item.quantity).catch(() => {});
        });
        // Replay pending action after merge.
        if (pending?.mode === 'add' && pending.product) {
          const added = addToCart(pending.product, pending.quantity);
          if (added) showNotification(`"${pending.product.name}" añadido al carrito`);
        } else if (pending?.mode === 'buyNow' && pending.product) {
          if (addToCart(pending.product, pending.quantity)) setCurrentView('cart');
        } else if (pending?.mode === 'checkout' && merged.length > 0) {
          setCurrentView('checkout');
        }
      })
      .catch(() => {});
  };

  const handleLogout = () => {
    clearSession();
    clearCart();
    setCurrentUser(null);
    setVentasModalOpen(false);
    showNotification('Has cerrado tu sesión.');
    if (currentView === 'pedidos') setCurrentView('home');
  };

  const handleAddToCartWithNotification = (product: Product, quantity: number = 1) => {
    if (!currentUser || currentUser.tipo !== 'cliente') {
      setPendingCartAction({ product, quantity, mode: 'add' });
      setAuthModal('login');
      return false;
    }
    const added = addToCart(product, quantity);
    if (!added) return false;
    showNotification(`"${product.name}" (${quantity > 1 ? `${quantity}x` : '1x'}) añadido al carrito`);
    return true;
  };

  const handleBuyNow = (product: Product, quantity: number = 1) => {
    if (!currentUser || currentUser.tipo !== 'cliente') {
      setPendingCartAction({ product, quantity, mode: 'buyNow' });
      setAuthModal('login');
      return false;
    }
    if (handleAddToCartWithNotification(product, quantity)) {
      setCurrentView('cart');
      return true;
    }
    return false;
  };

  const handleRemoveItemWithNotification = (productId: string) => {
    removeItem(productId);
    showNotification('Producto eliminado del carrito');
  };

  const handleCheckout = () => {
    if (!currentUser || currentUser.tipo !== 'cliente') {
      setPendingCartAction({ quantity: 1, mode: 'checkout' });
      setAuthModal('login');
      return;
    }
    if (cartItems.length) setCurrentView('checkout');
  };

  /**
   * Registra primero la intención y sólo después crea el pedido. La transferencia
   * continúa en la tienda; la tarjeta se cobra en Stripe.
   */
  const handleConfirmOrder = async (payload: CrearPedidoPayload, idempotencyKey: string) => {
    if (!currentUser || currentUser.tipo !== 'cliente' || currentUser.id_cliente === undefined) {
      setAuthModal('login');
      throw new Error('Inicia sesión como cliente para completar la compra.');
    }

    await registrarIntencionCompraApi({
      productos: payload.items,
      monto_total: cartItems.reduce((sum, item) => sum + item.product.price * item.quantity, 0),
      canal_origen: 'web'
    }, idempotencyKey);

    const pedido = await crearPedidoApi(payload, idempotencyKey);

    if (payload.metodo_pago === 'transferencia') {
      clearCart();
      setCurrentView('pedidos');
      return;
    }

    const sesion = await crearSesionPagoApi(pedido.pedido.id_pedido);
    if (sesion.pagado) {
      // El backend concilió el cobro sin esperar al webhook: el pedido ya está pagado.
      clearCart();
      setCurrentView('pedidos');
      return;
    }
    if (!sesion.url) {
      throw new Error('No se pudo iniciar el pago con tarjeta. Inténtalo nuevamente.');
    }
    // Sin `clearCart()`: el carrito se vacía recién cuando el pago está pagado.
    redirigirAStripe(sesion.url);
  };

  const handleNavigateToCatalog = (category?: string) => {
    if (category) {
      setSelectedCatalogCategory(category);
    }
    setCurrentView('catalog');
  };

  return (
    <div className="app-wrapper">
      {/* Header con Logotipo LesGo, Dientes Lego y Estado de Autenticación */}
      <Navbar
        currentView={currentView}
        setCurrentView={setCurrentView}
        cartCount={totalItems}
        currentUser={currentUser}
        onOpenAuth={() => setAuthModal('login')}
        onLogout={handleLogout}
        onOpenVentasModal={() => setVentasModalOpen(true)}
      />

      {/* Notificación flotante de acción */}
      {notification && (
        <div
          style={{
            position: 'fixed',
            top: '84px',
            right: '24px',
            backgroundColor: '#0F172A',
            color: '#FFFFFF',
            padding: '12px 20px',
            borderRadius: '16px',
            boxShadow: '0 12px 28px -6px rgba(15, 23, 42, 0.25)',
            border: '1px solid #334155',
            zIndex: 1100,
            fontSize: '14px',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}
        >
          <span>{notification}</span>
        </div>
      )}

      {/* Contenido Principal según Vista Activa */}
      <main className="main-content">
        {currentView === 'home' && (
          <HomeView
            onNavigateToCatalog={handleNavigateToCatalog}
            onAddToCart={handleAddToCartWithNotification}
            onOpenApplicationModal={() => setApplicationModalOpen(true)}
            onSelectProduct={(product) => setCurrentView(currentView, product.id)}
          />
        )}

        {currentView === 'catalog' && (
          <CatalogView
            initialCategory={selectedCatalogCategory}
            onAddToCart={handleAddToCartWithNotification}
            onSelectProduct={(product) => setCurrentView(currentView, product.id)}
          />
        )}

        {currentView === 'cart' && (
          <CartView
            cartItems={cartItems}
            onUpdateQuantity={updateQuantity}
            onRemoveItem={handleRemoveItemWithNotification}
            onCheckout={handleCheckout}
          />
        )}

        {currentView === 'nosotros' && (
          <AboutView onGoToCatalog={() => setCurrentView('catalog')} />
        )}

        {currentView === 'checkout' && (
          <CheckoutView
            onBack={() => setCurrentView('cart')}
            onConfirm={handleConfirmOrder}
            currentUser={currentUser}
          />
        )}

        {currentView === 'checkout-success' && (
          <CheckoutSuccessView
            onClearCart={clearCart}
            onGoToOrders={() => setCurrentView('pedidos')}
            onGoToCatalog={() => setCurrentView('catalog')}
            onBackToCheckout={() => setCurrentView('checkout')}
          />
        )}

        {currentView === 'contacto' && (
          <ContactView />
        )}

        {/* Vista de Detalle de Producto al hacer clic en un set */}
        {productId && (
          <ProductDetailLoader
            key={productId}
            id={productId}
            onClose={closeProduct}
            onAddToCart={handleAddToCartWithNotification}
            onBuyNow={handleBuyNow}
          />
        )}
        {/* Vista de Pedidos para Usuarios Autenticados */}
      
        {currentView === 'pedidos' && (
          <OrdersView
            currentUser={currentUser}
            onOpenLogin={() => setAuthModal('login')}
            onGoToCatalog={() => setCurrentView('catalog')}
          />
        )}

      </main>
      {/* Modales de Autenticación */}
      {authModal && (
        <AuthModal
          onClose={() => setAuthModal(null)}
          onLoginSuccess={handleLoginSuccess}
          message={
            pendingCartAction?.mode === 'add'
              ? 'Inicia sesión para agregar productos al carrito.'
              : pendingCartAction?.mode === 'buyNow'
              ? 'Inicia sesión para comprar este producto.'
              : pendingCartAction?.mode === 'checkout'
              ? 'Inicia sesión para completar tu compra.'
              : undefined
          }
        />
      )}

      {/* Modal Módulo de Ventas ERP para Empleados */}
      {ventasModalOpen && currentUser && currentUser.acceso_modulo_ventas && (
        <VentasModal
          usuario={currentUser}
          token={getSession().token ?? ''}
          onClose={() => setVentasModalOpen(false)}
        />
      )}

      {infoModal && (
        <InfoModal
          type={infoModal}
          onClose={() => setInfoModal(null)}
        />
      )}

      {applicationModalOpen && (
        <PostulacionModal onClose={() => setApplicationModalOpen(false)} />
      )}
    </div>
  );
}

export default App;
