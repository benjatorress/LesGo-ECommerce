import type { CartItem, Product } from '../data/products';

export const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

export interface FilterParams {
  categoria?: string;
  min_precio?: number;
  max_precio?: number;
  min_piezas?: number;
  max_piezas?: number;
  edad?: string;
  search?: string;
}

export interface ApiResponse {
  success: boolean;
  total: number;
  productos: Product[];
  filtrosAplicados?: Record<string, unknown>;
}

export interface ProductDetailResponse {
  success: boolean;
  producto: Product;
}

const CATALOG_TIMEOUT_MS = 12_000;

/**
 * Catálogo real: siempre consulta GET /api/productos (sin fallback local).
 */
export async function getProductosApi(filters: FilterParams = {}): Promise<Product[]> {
  const queryParams = new URLSearchParams();

  if (filters.categoria && filters.categoria !== 'all') {
    queryParams.append('categoria', filters.categoria);
  }
  if (filters.min_precio !== undefined && filters.min_precio > 0) {
    queryParams.append('min_precio', filters.min_precio.toString());
  }
  if (filters.max_precio !== undefined && filters.max_precio > 0) {
    queryParams.append('max_precio', filters.max_precio.toString());
  }
  if (filters.min_piezas !== undefined && filters.min_piezas > 0) {
    queryParams.append('min_piezas', filters.min_piezas.toString());
  }
  if (filters.max_piezas !== undefined && filters.max_piezas > 0) {
    queryParams.append('max_piezas', filters.max_piezas.toString());
  }
  if (filters.edad && filters.edad !== 'all') {
    queryParams.append('edad', filters.edad);
  }
  if (filters.search && filters.search.trim()) {
    queryParams.append('search', filters.search.trim());
  }

  const url = `${API_BASE_URL}/productos${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CATALOG_TIMEOUT_MS);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Error HTTP: ${res.status}`);
    }
    const data: ApiResponse = await res.json();
    if (data.success && Array.isArray(data.productos)) {
      return data.productos;
    }
    throw new Error('Respuesta de catálogo inválida.');
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'No se pudo cargar el catálogo.', { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Consulta el detalle de un producto por ID o código GET /api/productos/:id
 */
export async function getProductoByIdApi(id: string, signal?: AbortSignal): Promise<Product | null> {
  const url = `${API_BASE_URL}/productos/${encodeURIComponent(id)}`;

  try {
    const res = await fetch(url, { signal });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Error HTTP: ${res.status}`);
    }
    const data: ProductDetailResponse = await res.json();
    if (!data.success || !data.producto) throw new Error('Detalle de producto inválido.');
    return data.producto;
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'No se pudo cargar el producto.', { cause: error });
  }
}

/* ==========================================================================
   CARRITO GUARDADO EN BASE DE DATOS
   ========================================================================== */

export interface CarritoResponse {
  success: boolean;
  carrito: { id_carrito: number; fecha_creacion: string } | null;
  items: CartItem[];
  omitidos: number[];
}

/**
 * Consulta el carrito guardado del cliente autenticado GET /api/carrito
 */
export async function getCarritoApi(token: string, signal?: AbortSignal): Promise<CartItem[]> {
  const res = await fetch(`${API_BASE_URL}/carrito`, {
    headers: { Authorization: `Bearer ${token}` },
    signal
  });
  if (!res.ok) {
    throw new Error(`Error HTTP: ${res.status}`);
  }
  const data: CarritoResponse = await res.json();
  if (!data.success || !Array.isArray(data.items)) {
    throw new Error('Respuesta de carrito inválida.');
  }
  return data.items.map(({ product, quantity }) => ({ product, quantity, saved: true }));
}

/**
 * Guarda la nueva cantidad de un producto del carrito PATCH /api/carrito/items/:idProducto
 */
export async function updateCarritoItemApi(token: string, productId: string, cantidad: number): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/carrito/items/${encodeURIComponent(productId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ cantidad })
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(`${data?.message || 'Error del servidor'} (HTTP ${res.status})`);
  }
}

export async function addCarritoItemApi(token: string, productId: string, cantidad: number): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/carrito/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ idProducto: productId, cantidad })
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(`${data?.message || 'Error del servidor'} (HTTP ${res.status})`);
  }
}

export async function removeCarritoItemApi(token: string, productId: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/carrito/items/${encodeURIComponent(productId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(`${data?.message || 'Error del servidor'} (HTTP ${res.status})`);
  }
}

/**
 * Vacía el carrito guardado del cliente autenticado DELETE /api/carrito
 * Devuelve la cantidad de líneas eliminadas.
 */
export async function clearCarritoApi(token: string): Promise<number> {
  const res = await fetch(`${API_BASE_URL}/carrito`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(`${data?.message || 'Error del servidor'} (HTTP ${res.status})`);
  }
  const data = await res.json().catch(() => null);
  return data?.eliminados ?? 0;
}

/* ==========================================================================
   SERVICIOS DE AUTENTICACIÓN (LOGIN / SESIÓN)
   ========================================================================== */

export interface Usuario {
  tipo: 'empleado' | 'cliente';
  id_empleado?: number;
  id_cliente?: number;
  nombre: string;
  apellido?: string;
  nombre_completo: string;
  rut: string;
  email: string;
  direccion?: string;
  telefono?: string;
  id_cargo?: number;
  id_departamento?: number;
  fecha_ingreso?: string;
  estado: string;
  role?: string;
  roles?: string[];
  acceso_modulo_ventas: boolean;
}

export interface LoginCredentials {
  identificador: string;
  password: string;
}

export type AuthFailureReason =
  | 'missing_fields'
  | 'invalid_field_length'
  | 'invalid_credentials'
  | 'user_inactive'
  | 'account_locked'
  | 'too_many_attempts'
  | 'customer_not_provisioned'
  | 'validator_disabled'
  | 'directory_unavailable'
  | 'access_denied'
  | 'auth_unavailable'
  | 'network_error'
  | 'unknown_error';

export interface AuthResponse {
  success: boolean;
  message: string;
  token?: string;
  usuario?: Usuario;
  reason?: AuthFailureReason;
  statusHttp?: number;
}

export interface SalesMetrics {
  salesToday: number | null;
  closedOrders: number | null;
  clientsAttended: number | null;
  errors: {
    ecommerce: string | null;
    crm: string | null;
  };
  generatedAt: string;
}

const STORAGE_KEY_TOKEN = 'lesgo_auth_token';
const STORAGE_KEY_USER = 'lesgo_auth_user';

/** Guarda el token y el usuario en LocalStorage (y SessionStorage de respaldo). */
export function saveSession(token: string, usuario: Usuario): void {
  try {
    localStorage.setItem(STORAGE_KEY_TOKEN, token);
    localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(usuario));
    sessionStorage.setItem(STORAGE_KEY_TOKEN, token);
    sessionStorage.setItem(STORAGE_KEY_USER, JSON.stringify(usuario));
  } catch (err) {
    console.warn('No se pudo guardar la sesión en Storage:', err);
  }
}

/** Obtiene la sesión almacenada actualmente. */
export function getSession(): { token: string | null; usuario: Usuario | null } {
  try {
    const token = localStorage.getItem(STORAGE_KEY_TOKEN) || sessionStorage.getItem(STORAGE_KEY_TOKEN);
    const rawUser = localStorage.getItem(STORAGE_KEY_USER) || sessionStorage.getItem(STORAGE_KEY_USER);
    const usuario = rawUser ? (JSON.parse(rawUser) as Usuario) : null;
    return { token, usuario };
  } catch {
    return { token: null, usuario: null };
  }
}

/** Elimina la sesión de LocalStorage y SessionStorage. */
export function clearSession(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_TOKEN);
    localStorage.removeItem(STORAGE_KEY_USER);
    sessionStorage.removeItem(STORAGE_KEY_TOKEN);
    sessionStorage.removeItem(STORAGE_KEY_USER);
  } catch (err) {
    console.warn('Error al limpiar la sesión:', err);
  }
}

/**
 * Login de clientes: POST /api/auth/login-cliente.
 * La contraseña viaja al backend, que la reenvía al módulo externo de
 * validación. No hay fallback local: si el validador no responde, no hay sesión.
 */
export async function loginApi(credentials: LoginCredentials): Promise<AuthResponse> {
  const identificador = credentials.identificador?.trim();
  const password = credentials.password ?? '';

  if (!identificador || !password) {
    return {
      success: false,
      message: 'Ingresa tu correo o RUT y tu contraseña.',
      reason: 'missing_fields',
      statusHttp: 400
    };
  }

  try {
    const response = await fetch(`${API_BASE_URL}/auth/login-cliente`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identificador, password })
    });

    const data = await response.json();

    if (!response.ok) {
      const fallbackReason: AuthFailureReason =
        response.status === 401 ? 'invalid_credentials'
          : response.status === 423 ? 'account_locked'
            : response.status === 429 ? 'too_many_attempts'
              : response.status === 503 ? 'auth_unavailable'
                : 'unknown_error';

      return {
        success: false,
        message: data.message || 'No se pudo iniciar sesión.',
        reason: (data.reason as AuthFailureReason) || fallbackReason,
        statusHttp: response.status
      };
    }

    if (!data.success || !data.token || !data.usuario) {
      return {
        success: false,
        message: 'Respuesta de autenticación inválida.',
        reason: 'unknown_error',
        statusHttp: response.status
      };
    }

    saveSession(data.token, data.usuario);

    return {
      success: true,
      message: data.message || 'Inicio de sesión exitoso',
      token: data.token,
      usuario: data.usuario,
      statusHttp: response.status
    };
  } catch {
    return {
      success: false,
      message: 'No se pudo conectar con el servidor de autenticación.',
      reason: 'network_error'
    };
  }
}

/**
 * Login de empleados: POST /api/auth/login.
 * El backend delega la autenticación y autorización del módulo a RRHH.
 */
export async function loginEmpleadoApi(credentials: LoginCredentials): Promise<AuthResponse> {
  const username = credentials.identificador?.trim();
  const password = credentials.password ?? '';

  if (!username || !password) {
    return {
      success: false,
      message: 'Ingresa tu usuario RRHH y contraseña.',
      reason: 'missing_fields',
      statusHttp: 400
    };
  }

  try {
    const response = await fetch(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await response.json();

    if (!response.ok) {
      return {
        success: false,
        message: data.message || 'No se pudo iniciar sesión como empleado.',
        reason: (data.reason as AuthFailureReason) || (
          data.code === 'VENTAS_ACCESS_DENIED' ? 'access_denied'
            : response.status === 401 ? 'invalid_credentials'
              : response.status === 403 ? 'access_denied'
                : response.status === 503 ? 'auth_unavailable'
                  : 'unknown_error'
        ),
        statusHttp: response.status
      };
    }

    if (!data.success || !data.token || !data.usuario) {
      return {
        success: false,
        message: 'Respuesta de autenticación inválida.',
        reason: 'unknown_error',
        statusHttp: response.status
      };
    }

    if (data.usuario.tipo !== 'empleado') {
      return {
        success: false,
        message: 'Esta opción es solo para cuentas de empleado.',
        reason: 'invalid_credentials',
        statusHttp: response.status
      };
    }

    saveSession(data.token, data.usuario);
    return {
      success: true,
      message: data.message || 'Inicio de sesión exitoso',
      token: data.token,
      usuario: data.usuario,
      statusHttp: response.status
    };
  } catch {
    return {
      success: false,
      message: 'No se pudo conectar con el servidor de autenticación.',
      reason: 'network_error'
    };
  }
}

export async function loginWithRrhhSessionApi(accessToken: string): Promise<AuthResponse> {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/rrhh-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken })
    });
    const data = await response.json();

    if (!response.ok || !data.success || !data.token || !data.usuario) {
      return {
        success: false,
        message: data.message || 'No se pudo validar la sesión de RRHH.',
        reason: response.status === 401 ? 'invalid_credentials'
          : response.status === 403 ? 'access_denied'
            : 'unknown_error',
        statusHttp: response.status
      };
    }

    saveSession(data.token, data.usuario);
    return {
      success: true,
      message: data.message || 'Sesión iniciada con RRHH.',
      token: data.token,
      usuario: data.usuario,
      statusHttp: response.status
    };
  } catch {
    return {
      success: false,
      message: 'No se pudo conectar con el servidor de autenticación.',
      reason: 'network_error'
    };
  }
}

export async function getSalesMetrics(token: string, signal?: AbortSignal): Promise<SalesMetrics> {
  const response = await fetch(`${API_BASE_URL}/ventas/metricas`, {
    headers: { Authorization: `Bearer ${token}` },
    signal
  });
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(data?.message || 'No se pudieron cargar las métricas de ventas.');
  }
  if (
    data?.success !== true
    || !(data.salesToday === null || Number.isFinite(data.salesToday))
    || !(data.closedOrders === null || Number.isInteger(data.closedOrders))
    || !(data.clientsAttended === null || Number.isInteger(data.clientsAttended))
    || typeof data.errors?.ecommerce !== 'string' && data.errors?.ecommerce !== null
    || typeof data.errors?.crm !== 'string' && data.errors?.crm !== null
    || typeof data.generatedAt !== 'string'
  ) {
    throw new Error('El servidor devolvió métricas de ventas inválidas.');
  }

  return {
    salesToday: data.salesToday,
    closedOrders: data.closedOrders,
    clientsAttended: data.clientsAttended,
    errors: data.errors,
    generatedAt: data.generatedAt
  };
}
