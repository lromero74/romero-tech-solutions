import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { operatorRouter } from './patchApprovals.js';

// Handlers only (guards skipped): proves the tenant scoping behind the permission check.
const handler = (method, path) =>
  operatorRouter.stack.find((l) => l.route?.path === path && l.route.methods[method]).route.stack.at(-1).handle;
const CLIENT = { id: 'u1', role: 'client', userType: 'client', business_id: 'b1' };
let calls;

before(() => {
  for (const m of ['log', 'error']) mock.method(console, m, () => {});
  mock.method(pg.Pool.prototype, 'query', async (text, params) => {
    calls.push({ text, params });
    return { rows: /FROM patch_approvals WHERE id/.test(text) ? [{ id: 'p1', business_id: 'b2', status: 'pending' }] : [] };
  });
});
after(() => mock.restoreAll());
beforeEach(() => { calls = []; });

async function run(method, path, req) {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handler(method, path)({ params: {}, query: {}, body: {}, headers: {}, ...req }, res);
  return res;
}

test('a client account only ever lists its own business, whatever it asks for', async () => {
  await run('get', '/', { user: CLIENT, query: { business_id: 'b2' } });
  assert.deepEqual(calls[0].params, ['b1']);
});

test('a client account cannot decide another business\'s patch', async () => {
  const res = await run('post', '/:id/decision', { user: CLIENT, params: { id: 'p1' }, body: { action: 'approve' } });
  assert.equal(res.statusCode, 403);
  assert.equal(calls.filter((c) => /UPDATE/.test(c.text)).length, 0);
});

test('staff can still scope the list to any business', async () => {
  await run('get', '/', { user: { id: 'e1', role: 'manager', userType: 'employee' }, query: { business_id: 'b2' } });
  assert.deepEqual(calls[0].params, ['b2']);
});
