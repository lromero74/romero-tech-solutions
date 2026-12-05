// Permanent client delete must run inside ONE transaction (BEGIN ... COMMIT),
// rolling back on any failure. The real `query`/`transaction` helpers run on top
// of a stubbed pg Pool (no database is ever contacted).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const log = []; // every statement, tagged by connection: 'pool' or 'client'
let failOn = null; // substring of SQL that should throw (on the tx client)
let counts = { files: 0, foreign: 0 };

function fakeResult(sql) {
  if (/SELECT id FROM employees/.test(sql)) return { rows: [] };
  if (/SELECT id FROM users/.test(sql)) return { rows: [{ id: 'u1' }] };
  if (/FROM t_client_files\s+WHERE uploaded_by_user_id/.test(sql)) return { rows: [{ count: counts.files }] };
  if (/created_by_user_id = \$1 AND client_id <> \$1/.test(sql)) return { rows: [{ count: counts.foreign }] };
  if (/DELETE FROM users/.test(sql)) return { rows: [{ id: 'u1', email: 'a@b.c' }] };
  return { rows: [] };
}

mock.method(pg.Pool.prototype, 'query', async function (sql) {
  log.push({ conn: 'pool', sql: String(sql) });
  return fakeResult(String(sql));
});
mock.method(pg.Pool.prototype, 'connect', async function () {
  return {
    query: async (sql) => {
      log.push({ conn: 'client', sql: String(sql) });
      if (failOn && String(sql).includes(failOn)) throw new Error('boom');
      return fakeResult(String(sql));
    },
    release: () => log.push({ conn: 'client', sql: 'RELEASE' })
  };
});

const { default: usersRouter } = await import('./users.js');

const layer = usersRouter.stack.find(l => l.route && l.route.path === '/users/:id' && l.route.methods.delete);
const handler = layer.route.stack[layer.route.stack.length - 1].handle;

async function run() {
  log.length = 0;
  const res = {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }
  };
  await handler({ params: { id: 'u1' }, query: { hardDelete: 'true' }, session: {} }, res);
  return res;
}
const txSql = () => log.filter(l => l.conn === 'client').map(l => l.sql);

test('happy path: every cleanup statement and the final DELETE run in one BEGIN..COMMIT', async () => {
  failOn = null; counts = { files: 0, foreign: 0 };
  const res = await run();
  assert.equal(res.statusCode, 200);
  const sqls = txSql();
  assert.equal(sqls[0], 'BEGIN');
  assert.equal(sqls[sqls.length - 2], 'COMMIT');
  assert.ok(sqls.some(s => /DELETE FROM users/.test(s)), 'final DELETE in tx');
  assert.ok(sqls.some(s => /DELETE FROM zenithgrid_licenses/.test(s)), 'cleanup in tx');
  const poolDeletes = log.filter(l => l.conn === 'pool' && /DELETE|UPDATE/.test(l.sql));
  assert.equal(poolDeletes.length, 0, 'no destructive statement may bypass the transaction');
});

test('failure on a late statement rolls back, never commits, returns 500', async () => {
  failOn = 'UPDATE t_client_storage_quotas';
  counts = { files: 0, foreign: 0 };
  const res = await run();
  assert.equal(res.statusCode, 500);
  const sqls = txSql();
  assert.ok(sqls.includes('ROLLBACK'));
  assert.ok(!sqls.includes('COMMIT'));
  assert.ok(!sqls.some(s => /DELETE FROM users/.test(s)), 'final DELETE not reached');
});

test('uploaded-files guard returns 400 and deletes nothing', async () => {
  failOn = null; counts = { files: 2, foreign: 0 };
  const res = await run();
  assert.equal(res.statusCode, 400);
  assert.ok(!log.some(l => /DELETE|UPDATE/.test(l.sql) && l.sql !== 'ROLLBACK'));
  assert.ok(!txSql().includes('COMMIT'), 'guard exit must not commit');
});

test('foreign-created-requests guard returns 400 and deletes nothing', async () => {
  failOn = null; counts = { files: 0, foreign: 3 };
  const res = await run();
  assert.equal(res.statusCode, 400);
  assert.ok(!log.some(l => /DELETE|UPDATE/.test(l.sql)));
});
