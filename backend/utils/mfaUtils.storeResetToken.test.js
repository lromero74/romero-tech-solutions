// storePasswordResetToken must never run destructive DDL (it is reached from the
// public /forgot-password route). Real helper runs on a stubbed pg Pool.

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const calls = [];
mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
  calls.push({ sql: String(sql), params });
  return { rows: [], rowCount: 0 };
});

const { storePasswordResetToken } = await import('./mfaUtils.js');

async function run() {
  calls.length = 0;
  await storePasswordResetToken('u1', 'client', 'a@b.c', 'tok', '123456', 15);
  return calls.slice();
}

test('never executes DROP TABLE or TRUNCATE', async () => {
  const stmts = await run();
  assert.ok(stmts.length > 0);
  for (const { sql } of stmts) {
    assert.doesNotMatch(sql, /DROP\s+TABLE/i);
    assert.doesNotMatch(sql, /TRUNCATE/i);
  }
});

test('any schema-ensure is CREATE TABLE IF NOT EXISTS with widened columns and no data alteration', async () => {
  const stmts = await run();
  for (const { sql } of stmts) {
    if (/CREATE\s+TABLE/i.test(sql)) {
      assert.match(sql, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+password_reset_tokens/i);
      assert.match(sql, /reset_token\s+TEXT\s+NOT NULL/i);
      assert.match(sql, /reset_code\s+VARCHAR\(32\)\s+NOT NULL/i);
      assert.match(sql, /UNIQUE\s*\(\s*email\s*\)/i);
    }
    assert.doesNotMatch(sql, /ALTER\s+TABLE|DELETE\s+FROM/i);
  }
});

test('upsert still runs with same parameters in the same order', async () => {
  const stmts = await run();
  const up = stmts.find(c => /INSERT INTO password_reset_tokens/i.test(c.sql));
  assert.ok(up);
  assert.match(up.sql, /ON CONFLICT \(email\)/);
  assert.deepEqual(up.params.slice(0, 5), ['u1', 'client', 'a@b.c', 'tok', '123456']);
  assert.ok(up.params[5] instanceof Date);
  assert.equal(up.params.length, 6);
});
