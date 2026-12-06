import { test } from 'node:test';
import assert from 'node:assert/strict';
import router, { makeLookupsHandler, LOOKUPS_PERMISSION } from './lookups.js';

const mkRes = () => { const r = { status(s) { r.code = s; return r; }, json(b) { r.body = b; return r; } }; return r; };

test('returns urgency and priority lists', async () => {
  const log = [];
  const pool = { query: async (sql) => {
    log.push(sql);
    if (/FROM urgency_levels/.test(sql)) return { rows: [{ id: 'u1', name: 'Normal', description: 'd' }] };
    if (/FROM priority_levels/.test(sql)) return { rows: [{ id: 'p1', name: 'Medium', description: null, colorCode: '#fff' }] };
    return { rows: [] };
  } };
  const res = mkRes();
  await makeLookupsHandler(async () => pool)({}, res);
  assert.equal(res.body.success, true);
  assert.deepEqual(res.body.data.urgencyLevels.map(r => r.name), ['Normal']);
  assert.deepEqual(res.body.data.priorityLevels.map(r => r.id), ['p1']);
  assert.ok(log.every(s => /^\s*SELECT/i.test(s)));
});

test('500 with generic message on DB error', async () => {
  const pool = { query: async () => { throw new Error('secret relation detail'); } };
  const res = mkRes();
  await makeLookupsHandler(async () => pool)({}, res);
  assert.equal(res.code, 500);
  assert.equal(res.body.success, false);
  assert.ok(!JSON.stringify(res.body).includes('secret'));
});

test('route is permission-gated', () => {
  assert.equal(LOOKUPS_PERMISSION, 'view.service_requests.enable');
  const layer = router.stack.find(l => l.route?.path === '/service-request-lookups');
  assert.ok(layer, 'route registered');
  assert.equal(layer.route.methods.get, true);
  assert.ok(layer.route.stack.length >= 2, 'permission middleware + handler');
});
