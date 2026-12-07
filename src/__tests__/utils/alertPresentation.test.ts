import fs from 'fs';
import path from 'path';
import { CATALOG, describeAlert, msgText, renderMsg } from '../../../backend/utils/alertPresentation.js';
import { FIXTURES, NOW } from '../../test-utils/alertFixtures';

const MIG_DIR = path.join(__dirname, '../../../backend/migrations');
const m105 = fs.readFileSync(path.join(MIG_DIR, '105_alert_detail_translations.sql'), 'utf8');
const rowRe = /^\s*\('client', '([^']+)', '((?:[^']|'')*)', '((?:[^']|'')*)'\),?$/gm;
const rows = [...m105.matchAll(rowRe)].map((m) => ({ key: m[1], en: m[2].replace(/''/g, "'"), es: m[3].replace(/''/g, "'") }));
const ph = (s: string) => (s.match(/\{+\w+\}+/g) || []).sort().join(',');

describe('migration 105 parity with the shared CATALOG', () => {
  it('has exactly one row per catalog key with identical en/es text', () => {
    expect(rows.length).toBe(Object.keys(CATALOG).length);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    for (const r of rows) {
      expect(CATALOG[r.key]).toBeDefined();
      expect(r.en).toBe(CATALOG[r.key].en);
      expect(r.es).toBe(CATALOG[r.key].es);
    }
  });
  it('keeps placeholders identical between en and es and has no empty values', () => {
    expect(rows.filter((r) => ph(r.en) !== ph(r.es)).map((r) => r.key)).toEqual([]);
    expect(rows.filter((r) => !r.en.trim() || !r.es.trim()).map((r) => r.key)).toEqual([]);
  });
});

describe('guard: every translation key the client variant can use exists in a migration', () => {
  const allSql = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql') && f < '106').map((f) => fs.readFileSync(path.join(MIG_DIR, f), 'utf8')).join('\n');
  const collect = (v: unknown, out: Set<string>) => {
    if (v && typeof v === 'object') {
      const o = v as { key?: string; template?: string; params?: Record<string, unknown> };
      if (typeof o.key === 'string' && o.template !== undefined) { out.add(o.key); Object.values(o.params || {}).forEach((p) => collect(p, out)); }
      else Object.values(v as object).forEach((p) => collect(p, out));
    }
  };
  it('all keys emitted for every fixture shape are seeded', () => {
    const keys = new Set<string>();
    for (const f of Object.values(FIXTURES)) {
      collect(describeAlert({ ...f, acknowledged_at: '2026-12-06T10:00:00Z', resolved_at: '2026-12-06T11:00:00Z', acknowledged_by: 'A', resolved_by: 'B' }, { now: NOW }), keys);
      collect(describeAlert(f, { now: NOW }), keys);
    }
    expect(keys.size).toBeGreaterThan(30);
    const missing = [...keys].filter((k) => !allSql.includes(`'${k}'`));
    expect(missing).toEqual([]);
  });
  it('every catalog key is seeded', () => {
    expect(Object.keys(CATALOG).filter((k) => !allSql.includes(`'${k}'`))).toEqual([]);
  });
});

describe('frontend consumption of the shared module', () => {
  it('describes every fixture without throwing and renders en/es text', () => {
    for (const [name, f] of Object.entries(FIXTURES)) {
      const d = describeAlert(f, { now: NOW });
      expect(msgText(d.title, 'en').length).toBeGreaterThan(0);
      expect(msgText(d.summary, 'es').length).toBeGreaterThan(0);
      expect(d.kind).toBeTruthy();
      expect(name).toBeTruthy();
    }
  });
  it('client lookup resolves through DB-style translations', () => {
    const d = describeAlert(FIXTURES.confluence, { now: NOW });
    const out = renderMsg(d.title, (k, tpl) => (k.endsWith('title.highUtilization') ? 'Uso alto de {metric} (db)' : tpl));
    expect(out).toBe('Uso alto de CPU (db)');
  });
});
