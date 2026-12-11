import test from 'node:test';
import assert from 'node:assert/strict';
import { COMUNAS_CHILE } from '../data/comunasChile.js';
import { allComunas, comunasByRegion, isValidComuna } from '../utils/chileanValidation.js';

test('incluye las 346 comunas de Chile agrupadas en 16 regiones', () => {
  const communes = allComunas();
  assert.equal(COMUNAS_CHILE.length, 16);
  assert.equal(communes.length, 346);
  assert.equal(new Set(communes).size, 346);
  assert.equal(Object.keys(comunasByRegion()).length, 16);
});

test('valida comunas del norte, centro y sur y rechaza valores ajenos', () => {
  for (const comuna of ['General Lagos', 'Ñuñoa', "O'Higgins", 'Torres del Paine']) {
    assert.equal(isValidComuna(comuna), true, `${comuna} debería ser válida`);
  }
  assert.equal(isValidComuna(''), false);
  assert.equal(isValidComuna('Comuna inventada'), false);
});
