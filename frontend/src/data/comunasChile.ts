import comunasJson from './comunas-chile.json';

export interface ComunaGroup {
  region: string;
  comunas: string[];
}

export const comunasByRegion: ComunaGroup[] = Object.entries(comunasJson).map(
  ([region, comunas]) => ({ region, comunas: comunas as string[] })
);

export const allComunas: string[] = comunasByRegion.flatMap((g) => g.comunas);

export function isValidComuna(value: string | null | undefined): boolean {
  return allComunas.includes(String(value ?? '').trim());
}
