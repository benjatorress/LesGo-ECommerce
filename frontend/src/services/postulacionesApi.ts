import { API_BASE_URL } from './api';

export interface CrearPostulacionPayload {
  name: string;
  surname: string;
  email: string;
  position: string;
  phone?: string;
  notes?: string;
}

export interface PostulacionResponse {
  id: number;
  status: string;
  message: string;
}

function isPostulacionResponse(value: unknown): value is PostulacionResponse {
  if (typeof value !== 'object' || value === null) return false;
  return 'id' in value
    && typeof value.id === 'number'
    && 'status' in value
    && typeof value.status === 'string'
    && 'message' in value
    && typeof value.message === 'string';
}

async function getErrorMessage(response: Response): Promise<string> {
  const result: unknown = await response.json().catch(() => null);
  if (
    typeof result === 'object'
    && result !== null
    && 'message' in result
    && typeof result.message === 'string'
  ) {
    return result.message;
  }
  return `No pudimos enviar tu postulación (HTTP ${response.status}).`;
}

export async function createPostulacionApi(
  payload: CrearPostulacionPayload
): Promise<PostulacionResponse> {
  const response = await fetch(`${API_BASE_URL}/postulaciones`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error(await getErrorMessage(response));
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new Error('RRHH devolvió una respuesta inválida.');
  }

  if (!isPostulacionResponse(result)) {
    throw new Error('RRHH devolvió una respuesta inválida.');
  }

  return result;
}
