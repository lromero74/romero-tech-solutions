import { enTranslations } from '../translations/en';
import { esTranslations } from '../translations/es';

describe('static translations parity (en.ts vs es.ts)', () => {
  const en = Object.keys(enTranslations);
  const es = Object.keys(esTranslations);

  it('every en.ts key exists in es.ts', () => {
    expect(en.filter((k) => !(k in esTranslations))).toEqual([]);
  });

  it('every es.ts key exists in en.ts', () => {
    expect(es.filter((k) => !(k in enTranslations))).toEqual([]);
  });

  it('placeholders match between languages', () => {
    const ph = (s: string) => (s.match(/\{+\w+\}+/g) || []).sort().join(',');
    const bad = en.filter(
      (k) => k in esTranslations && ph((enTranslations as Record<string, string>)[k]) !== ph((esTranslations as Record<string, string>)[k])
    );
    expect(bad).toEqual([]);
  });
});
