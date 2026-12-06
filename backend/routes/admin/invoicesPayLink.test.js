import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy_key_for_unit_tests';
const { default: router, buildPayLinkHandler } = await import('./invoices.js');

const ID = '11111111-1111-1111-1111-111111111111';
const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const mk = ({ row = { id: ID, invoice_number: 'INV-1', payment_status: 'due', total_amount: '50.00' }, mint } = {}) => {
  const logs = []; const mints = [];
  const handler = buildPayLinkHandler({
    getPool: async () => ({ query: async (sql, params) => ({ rows: params[0] === ID && row ? [row] : [] }) }),
    mint: mint || (async (q, id, o) => { mints.push({ id, o }); return { token: 'T'.repeat(43), expiresAt: new Date('2027-01-04T00:00:00Z') }; }),
    logger: { info: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) }
  });
  return { handler, logs, mints };
};

test('route is registered behind modify.invoices.enable', () => {
  const layer = router.stack.find(l => l.route && l.route.path === '/invoices/:id/pay-link');
  assert.ok(layer && layer.route.methods.post);
  assert.ok(layer.route.stack.length >= 2, 'permission middleware + handler');
});

test('returns the pay url + expiry for a payable invoice, createdBy = acting employee', async () => {
  const { handler, mints, logs } = mk();
  const res = mkRes();
  await handler({ params: { id: ID }, session: { userId: 'emp1' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.url, `https://romerotechsolutions.com/pay/${'T'.repeat(43)}`);
  assert.ok(res.body.expiresAt);
  assert.equal(mints[0].o.createdByEmployeeId, 'emp1');
  assert.ok(!logs.join('\n').includes('T'.repeat(43)), 'raw token not logged');
});

test('404 for bad uuid / missing invoice; 409 for paid or comped; never mints', async () => {
  for (const [row, id, code] of [[null, ID, 404], [undefined, 'nope', 404],
    [{ id: ID, payment_status: 'paid', total_amount: '5' }, ID, 409], [{ id: ID, payment_status: 'comped', total_amount: '5' }, ID, 409],
    [{ id: ID, payment_status: 'due', total_amount: '0.00' }, ID, 409]]) {
    const { handler, mints } = mk({ row });
    const res = mkRes();
    await handler({ params: { id }, session: { userId: 'e' } }, res);
    assert.equal(res.statusCode, code);
    assert.equal(mints.length, 0);
  }
});

test('mint failure is a generic 500', async () => {
  const { handler } = mk({ mint: async () => { throw new Error('db secret'); } });
  const res = mkRes();
  await handler({ params: { id: ID }, session: { userId: 'e' } }, res);
  assert.equal(res.statusCode, 500);
  assert.ok(!JSON.stringify(res.body).includes('secret'));
});
