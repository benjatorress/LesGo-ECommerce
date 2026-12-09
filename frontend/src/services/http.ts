import { API_BASE_URL, getSession } from './api';

export interface ApiErrorBody {
  success?: boolean;
  code?: string;
  message?: string;
  details?: unknown;
}

/**
 * Error tipado que se propaga desde el backend: lleva el `code` de negocio
 * (`STOCK_UNAVAILABLE`, `ORDER_EXPIRED`, ...) y el `details` enriquecido por línea
 * para que la UI pueda mostrar el stock actual.
 */
export class ApiError extends Error {
  status: number;
  code?: string;
  details?: unknown;

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Cliente HTTP mínimo compartido por los módulos de API que hablan con el
 * backend autenticado: inyecta el token de la sesión y normaliza los errores
 * en un `Error` con el `message` que devuelve el servidor.
 */
export async function request(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    const token = getSession().token;
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        ...init?.headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    });
  } catch {
    throw new Error('No se pudo conectar con el servidor. Inténtalo nuevamente.');
  }

  const data = (await res.json().catch(() => ({}))) as ApiErrorBody;
  if (!res.ok || !data.success) {
    throw new ApiError(
      data.message || `Error HTTP ${res.status}`,
      res.status,
      data.code,
      data.details
    );
  }
  return data as Record<string, unknown>;
}
