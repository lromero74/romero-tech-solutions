import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy_key_for_unit_tests';
const { default: router, buildMeHandler } = await import('./referrals.js');

const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

test('route is GET /me behind auth + client context + handler', () => {
  const layer = router.stack.find((l) => l.route && l.route.path === '/me');
  assert.ok(layer && layer.route.methods.get);
  assert.equal(layer.route.stack.length, 3);
});

test('summary is scoped by the authenticated user id only (body/query/params ignored)', async () => {
  const seen = [];
  const handler = buildMeHandler({
    getPool: async () => ({ query: async () => ({ rows: [] }) }),
    settings: async () => ({ enabled: true }),
    summary: async (q, userId) => { seen.push(userId); return { code: 'ABCD2345', stats: {}, rewards: [], referred: [{ initial: 'J', status: 'pending' }] }; }
  });
  const res = mkRes();
  await handler({ user: { id: 'me-1' }, body: { userId: 'victim', user_id: 'victim' }, query: { userId: 'victim' }, params: { id: 'victim' } }, res);
  assert.deepEqual(seen, ['me-1']);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.code, 'ABCD2345');
  assert.deepEqual(Object.keys(res.body.data.referred[0]).sort(), ['initial', 'status']);
});

test('401 without a user, 500 shape on failure (no internals leaked)', async () => {
  const h1 = buildMeHandler({ getPool: async () => ({}), settings: async () => ({ enabled: true }), summary: async () => ({}) });
  const r1 = mkRes(); await h1({}, r1);
  assert.equal(r1.statusCode, 401);
  const h2 = buildMeHandler({ getPool: async () => ({ query: async () => ({}) }), settings: async () => ({ enabled: true }), summary: async () => { throw new Error('secret sql detail'); } });
  const r2 = mkRes();
  const orig = console.error; console.error = () => {};
  try { await h2({ user: { id: 'u' } }, r2); } finally { console.error = orig; }
  assert.equal(r2.statusCode, 500);
  assert.ok(!JSON.stringify(r2.body).includes('secret'));
});

test('program disabled: returns {enabled:false} only and never builds a summary (no code is created)', async () => {
  let summaryCalled = false;
  const handler = buildMeHandler({
    getPool: async () => ({ query: async () => ({ rows: [] }) }),
    settings: async () => ({ enabled: false }),
    summary: async () => { summaryCalled = true; return { code: 'ABCD2345' }; }
  });
  const res = mkRes();
  await handler({ user: { id: 'me-1' } }, res);
  assert.equal(summaryCalled, false);
  assert.deepEqual(res.body, { success: true, data: { enabled: false } });
});

test('program enabled: summary is returned with enabled:true', async () => {
  const handler = buildMeHandler({
    getPool: async () => ({ query: async () => ({ rows: [] }) }),
    settings: async () => ({ enabled: true }),
    summary: async () => ({ code: 'ABCD2345', stats: {}, rewards: [], referred: [] })
  });
  const res = mkRes();
  await handler({ user: { id: 'me-1' } }, res);
  assert.equal(res.body.data.enabled, true);
  assert.equal(res.body.data.code, 'ABCD2345');
});
