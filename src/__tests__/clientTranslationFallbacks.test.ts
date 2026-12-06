import fs from 'fs';
import path from 'path';

const migration = fs.readFileSync(
  path.join(__dirname, '../../backend/migrations/088_client_translations_2.sql'),
  'utf8'
);

// rows look like: ('client', 'key', 'English', 'Español'),  ('' escapes a quote)
const rowRe = /^\s*\('(client|common|scheduler)', '([^']+)', '((?:[^']|'')*)', '((?:[^']|'')*)'\),?$/gm;
const rows = [...migration.matchAll(rowRe)].map((m) => ({ key: m[2], en: m[3], es: m[4] }));

describe('088_client_translations_2.sql', () => {
  it('has 65 rows with unique keys', () => {
    expect(rows.length).toBe(65);
    expect(new Set(rows.map((r) => r.key)).size).toBe(65);
  });

  it('does not duplicate keys already seeded by 087', () => {
    const m087 = fs.readFileSync(
      path.join(__dirname, '../../backend/migrations/087_client_translations.sql'),
      'utf8'
    );
    const dupes = rows.filter((r) => m087.includes(`'${r.key}'`)).map((r) => r.key);
    expect(dupes).toEqual([]);
  });

  it('keeps {placeholders} identical between en and es', () => {
    const ph = (s: string) => (s.match(/\{+\w+\}+/g) || []).sort().join(',');
    expect(rows.filter((r) => ph(r.en) !== ph(r.es)).map((r) => r.key)).toEqual([]);
  });

  it('has no empty values', () => {
    expect(rows.filter((r) => !r.en.trim() || !r.es.trim()).map((r) => r.key)).toEqual([]);
  });
});
