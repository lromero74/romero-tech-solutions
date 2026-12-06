import { test } from 'node:test';
import assert from 'node:assert/strict';
const { default: router, buildValidateHandler, referralValidateLimiter } = await import('./publicReferrals.js');

const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const json = true;
const mkReq = (body) => ({ body, is: (t) => json && t === 'application/json' });
const mk = (hits = ['GOODCODE']) => buildValidateHandler({
  getPool: async () => ({ query: async () => ({ rows: [] }) }),
  // owner info that must never be surfaced
  exists: async (q, code) => (hits.includes(code) ? { owner: 'Jane Doe', email: 'j@x.com' } && true : false)
});

test('route is POST /validate behind the strict limiter', () => {
  const layer = router.stack.find((l) => l.route && l.route.path === '/validate');
  assert.ok(layer && layer.route.methods.post);
  assert.equal(layer.route.stack.length, 2);
  assert.equal(layer.route.stack[0].handle, referralValidateLimiter);
});

test('hit, miss and garbage strings share one shape and status; no owner info', async () => {
  const h = mk();
  const outs = [];
  for (const code of ['GOODCODE', 'NOPE', '', '<script>alert(1)</script>', "' OR 1=1 --", 'x'.repeat(64)]) {
    const res = mkRes(); await h(mkReq({ code }), res); outs.push(res);
  }
  for (const r of outs) {
    assert.equal(r.statusCode, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ['data', 'success']);
    assert.deepEqual(Object.keys(r.body.data), ['valid']);
  }
  assert.equal(outs[0].body.data.valid, true);
  assert.equal(outs[1].body.data.valid, false);
  assert.ok(!JSON.stringify(outs[0].body).includes('Jane'));
});

test('400 for missing/non-string/oversized code, array body, non-JSON', async () => {
  const h = mk();
  for (const body of [undefined, null, [], {}, { code: 5 }, { code: { $ne: 1 } }, { code: 'x'.repeat(65) }]) {
    const res = mkRes(); await h(mkReq(body), res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(res.body.success, false);
  }
  const res = mkRes(); await h({ body: { code: 'A' }, is: () => false }, res);
  assert.equal(res.statusCode, 400);
});

test('500 on backend failure without leaking details', async () => {
  const h = buildValidateHandler({ getPool: async () => ({ query: async () => ({}) }), exists: async () => { throw new Error('pg secret'); } });
  const res = mkRes(); const orig = console.error; console.error = () => {};
  try { await h(mkReq({ code: 'A' }), res); } finally { console.error = orig; }
  assert.equal(res.statusCode, 500);
  assert.ok(!JSON.stringify(res.body).includes('secret'));
});
