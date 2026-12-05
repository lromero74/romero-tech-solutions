import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasAnyAdmin } from './bootstrap.js';

// Zero-admin gate for POST /auth/bootstrap-admin: single-use by
// construction — the moment one admin row exists, bootstrap must refuse.
test('hasAnyAdmin is true when an admin row exists', async () => {
  const queryFn = async () => ({ rows: [{ admin_count: '2' }] });
  assert.equal(await hasAnyAdmin(queryFn), true);
});

test('hasAnyAdmin is false on an empty admin table', async () => {
  const queryFn = async () => ({ rows: [{ admin_count: '0' }] });
  assert.equal(await hasAnyAdmin(queryFn), false);
});

// Regression (2026-12-05): demoting the only 'admin'-role employee while an
// 'executive' account exists reopened POST /auth/bootstrap-admin (anyone could
// self-create an admin) and flipped the login page to "create first account".
// Any active, non-deleted privileged employee (admin OR executive) closes the gate.
test('privileged check counts admin AND executive roles, active and not soft-deleted', async () => {
  let seen;
  const queryFn = async (sql, params) => { seen = { sql, params }; return { rows: [{ admin_count: '1' }] }; };
  assert.equal(await hasAnyAdmin(queryFn), true);
  assert.deepEqual([...seen.params[0]].sort(), ['admin', 'executive']);
  assert.match(seen.sql, /r\.name = ANY\(\$1\)/);
  assert.match(seen.sql, /e\.is_active = true/);
  assert.match(seen.sql, /e\.soft_delete = false/);
});
