// Adversarial review, minor f: code references migration-118 columns
// unconditionally, so a code-before-migration deploy would 500 every
// metrics ingest and the whole device list. The startup schema check
// must fail closed with the exact migration file named.
process.env.CSRF_SECRET = process.env.CSRF_SECRET || 'test-secret-that-is-long-enough-for-startup-checks';

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

let mode = 'missing';
mock.method(pg.Pool.prototype, 'query', async () => {
  if (mode === 'down') throw new Error('connect ECONNREFUSED');
  if (mode === 'present') return { rows: [{ column_name: 'patch_scan_ok' }] };
  return { rows: [] };
});

const { validateRequiredSchema } = await import('./productionHardening.js');

test('missing required columns fail with the migration file named', async () => {
  mode = 'missing';
  const r = await validateRequiredSchema();
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => /118/.test(e)), 'names migration 118');
});

test('present columns pass', async () => {
  mode = 'present';
  const r = await validateRequiredSchema();
  assert.equal(r.valid, true);
});

test('unreachable DB warns instead of blocking boot', async () => {
  mode = 'down';
  const r = await validateRequiredSchema();
  assert.equal(r.valid, true);
  assert.ok(r.warnings.length > 0);
});
