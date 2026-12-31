import { describe, it, expect } from 'vitest';
import { pt, en, es } from '../src/i18n';

// Paridade: en e es precisam das mesmas chaves que pt. Tradução ausente quebra o teste.
describe('traduções', () => {
  const keys = Object.keys(pt).sort();
  it('en tem todas as chaves de pt', () => expect(Object.keys(en).sort()).toEqual(keys));
  it('es tem todas as chaves de pt', () => expect(Object.keys(es).sort()).toEqual(keys));
  it('nenhum valor vazio', () => {
    for (const dict of [pt, en, es]) for (const [k, v] of Object.entries(dict)) expect(v, k).not.toBe('');
  });
});
