import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMUNAS_CHILE } from '../data/comunasChile.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// En Docker el contexto de build es ./backend, así que el JSON vive en backend/data.
// En modo host (npm run dev) el archivo original está en frontend/src/data.
// Mantener ambas copias sincronizadas si se actualiza el listado de comunas.
const comunasPaths = [
  join(__dirname, '..', 'data', 'comunas-chile.json'),
  join(__dirname, '..', '..', 'frontend', 'src', 'data', 'comunas-chile.json'),
];

function readComunasRaw() {
  for (const path of comunasPaths) {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      // probar el siguiente candidato
    }
  }
  throw new Error(`No se pudo cargar comunas-chile.json (rutas: ${comunasPaths.join(', ')})`);
}

let comunasSet = null;
function loadComunas() {
  if (comunasSet) return comunasSet;
  try {
    const raw = readComunasRaw();
    const all = Object.values(raw).flat();
    comunasSet = new Set(all.map((c) => String(c).trim()));
  } catch {
    comunasSet = new Set();
  }
  return comunasSet;
}

export function normalizeRut(value) {
  return String(value ?? '').toUpperCase().replace(/[^0-9K]/g, '');
}

export function calculateRutDv(body) {
  const digits = String(body ?? '').replace(/\D/g, '');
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

export function isValidRut(value) {
  const normalized = normalizeRut(value);
  if (!/^\d{6,8}[0-9K]$/.test(normalized)) return false;
  const body = normalized.slice(0, -1);
  if (/^0+$/.test(body)) return false;
  return calculateRutDv(body) === normalized.slice(-1);
}

export function formatRut(value) {
  const normalized = normalizeRut(value);
  if (!isValidRut(normalized)) return String(value ?? '').trim();
  const body = normalized.slice(0, -1);
  const dv = normalized.slice(-1);
  const withDots = body.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${withDots}-${dv}`;
}

export function normalizePhoneCl(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return '';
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

export function isValidPhoneCl(value) {
  return normalizePhoneCl(value) !== '';
}

export function isValidComuna(value) {
  const v = String(value ?? '').trim();
  if (!v) return false;
  return loadComunas().has(v);
}

export function validateAddress(value) {
  const v = String(value ?? '').trim();
  if (!v) return 'Ingresa tu dirección de entrega.';
  if (v.length < 5) return 'La dirección es demasiado corta.';
  if (v.length > 250) return 'La dirección es demasiado larga.';
  if (!/[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(v)) return 'La dirección debe incluir texto.';
  if (/[\u0000-\u001F\u007F]/.test(v)) return 'La dirección contiene caracteres no válidos.';
  return null;
}

export function validateCity(value) {
  const v = String(value ?? '').trim();
  if (!v) return 'Ingresa la ciudad.';
  if (v.length < 2) return 'La ciudad es demasiado corta.';
  if (v.length > 100) return 'La ciudad es demasiado larga.';
  if (!/^[A-Za-zÁÉÍÓÚáéíóúÑñÜü\s.'-]+$/.test(v)) return 'La ciudad contiene caracteres no válidos.';
  return null;
}

export function comunasByRegion() {
  return readComunasRaw();
}

export function allComunas() {
  return COMUNAS_CHILE.flatMap(({ comunas }) => comunas);
}
