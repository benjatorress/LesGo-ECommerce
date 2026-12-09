// Validaciones chilenas reutilizables para el checkout.
// Mantener sincronizado con backend/utils/chileanValidation.js.

export function normalizeRut(value: string | null | undefined): string {
  return String(value ?? '').toUpperCase().replace(/[^0-9K]/g, '');
}

export function calculateRutDv(body: string): string {
  const digits = body.replace(/\D/g, '');
  if (!digits || !/^\d+$/.test(digits)) return '';
  let sum = 0;
  let factor = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += Number(digits[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const remainder = 11 - (sum % 11);
  if (remainder === 11) return '0';
  if (remainder === 10) return 'K';
  return String(remainder);
}

export function isValidRut(value: string | null | undefined): boolean {
  const normalized = normalizeRut(value);
  if (!/^\d{6,8}[0-9K]$/.test(normalized)) return false;
  const body = normalized.slice(0, -1);
  if (/^0+$/.test(body)) return false;
  return calculateRutDv(body) === normalized.slice(-1);
}

export function formatRut(value: string | null | undefined): string {
  const normalized = normalizeRut(value);
  if (!isValidRut(normalized)) return String(value ?? '').trim();
  const body = normalized.slice(0, -1);
  const dv = normalized.slice(-1);
  const withDots = body.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${withDots}-${dv}`;
}

export function normalizePhoneCl(value: string | null | undefined): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return '';
  // Quitar prefijo de país si viene con 56...
  let national = digits;
  if (national.startsWith('56') && national.length === 11) {
    national = national.slice(2);
  }
  if (national.startsWith('0') && national.length === 10) {
    national = national.slice(1);
  }
  if (national.length !== 9) return '';
  if (!/^[2-9]/.test(national)) return '';
  return `+56${national}`;
}

export function isValidPhoneCl(value: string | null | undefined): boolean {
  return normalizePhoneCl(value) !== '';
}

export function formatPhoneCl(value: string | null | undefined): string {
  const normalized = normalizePhoneCl(value);
  if (!normalized) return String(value ?? '').trim();
  const national = normalized.slice(3); // sin +56
  if (national.startsWith('9')) {
    return `+56 9 ${national.slice(1, 5)} ${national.slice(5)}`;
  }
  return `+56 ${national[0]} ${national.slice(1, 5)} ${national.slice(5)}`;
}

export function validateAddress(value: string | null | undefined): string | null {
  const v = String(value ?? '').trim();
  if (!v) return 'Ingresa tu dirección de entrega.';
  if (v.length < 5) return 'La dirección es demasiado corta.';
  if (v.length > 250) return 'La dirección es demasiado larga.';
  if (!/[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(v)) return 'La dirección debe incluir texto.';
  const hasControlChars = [...v].some((char) => {
    const code = char.codePointAt(0);
    return code !== undefined && (code < 32 || code === 127);
  });
  if (hasControlChars) return 'La dirección contiene caracteres no válidos.';
  return null;
}

export function validateCity(value: string | null | undefined): string | null {
  const v = String(value ?? '').trim();
  if (!v) return 'Ingresa la ciudad.';
  if (v.length < 2) return 'La ciudad es demasiado corta.';
  if (v.length > 100) return 'La ciudad es demasiado larga.';
  if (!/^[A-Za-zÁÉÍÓÚáéíóúÑñÜü\s.'-]+$/.test(v)) return 'La ciudad contiene caracteres no válidos.';
  return null;
}

export function validateRutField(value: string | null | undefined): string | null {
  const v = String(value ?? '').trim();
  if (!v) return 'Ingresa tu RUT.';
  if (!isValidRut(v)) return 'El RUT no es válido. Revisa el dígito verificador.';
  return null;
}

export function validatePhoneField(value: string | null | undefined): string | null {
  const v = String(value ?? '').trim();
  if (!v) return 'Ingresa un teléfono de contacto.';
  if (!isValidPhoneCl(v)) return 'Ingresa un teléfono chileno de 9 dígitos (ej. +56 9 1234 5678).';
  return null;
}
