import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInvoicePayRouter, buildPublicInvoicePayload, checkoutIdempotencyKey } from './invoicePay.js';
import { mintPayToken } from '../../services/invoicePayTokens.js';
import { payLinkViewLimiter, payLinkCheckoutLimiter } from '../../middleware/security.js';

const SECRET_REASON = 'SECRET-OVERRIDE-REASON';
const invRow = {
  id: '11111111-1111-1111-1111-111111111111', invoice_number: 'INV-7', issue_date: '2026-12-01', due_date: '2026-12-31',
  business_id: 'b1', business_name: 'Acme LLC', payment_status: 'due', total_amount: '150.25', subtotal: '150.25',
  tax_rate: '0', tax_amount: '0', work_description: 'Fixed printer',
  actual_hours_breakdown: { billableMinutes: 90, override: { applied: true, reason: SECRET_REASON, setByName: 'Boss', setByEmployeeId: 'e9', setAt: 'x' } },
  original_cost_estimate: { total: 1 },
  // must never be exposed:
  notes: 'SECRET-INTERNAL-NOTES', primary_contact_email: 'leak@example.com', stripe_customer_id: 'cus_SECRET'
};

function setup({ invoice = {}, stripeImpl } = {}) {
  const tokens = []; const logs = []; const stripeCalls = [];
  const { manualStarts, ...invoiceCols } = invoice;
  const inv = { ...invRow, ...invoiceCols };
  const query = async (sql, params) => {
    if (/WITH revoked AS/.test(sql)) { tokens.push({ hash: params[1] }); return { rows: [{ expires_at: new Date(Date.now() + 86400000) }] }; }
    if (/FROM invoice_pay_tokens t/.test(sql)) {
      const t = tokens.find(x => x.hash === params[0]);
      return { rows: t ? [{ ...inv, token_id: 't1', expires_at: new Date(Date.now() + 86400000), revoked_at: null }] : [] };
    }
    if (/FROM service_request_time_entries/.test(sql)) return { rows: (manualStarts || []).map(t => ({ start_time: t })) };
    return { rows: [] };
  };
  const createCheckoutSession = stripeImpl || (async (p) => { stripeCalls.push(p); return { id: 'cs_1', url: 'https://checkout.stripe.test/c/1' }; });
  const logger = { info: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
  const router = buildInvoicePayRouter({ query, createCheckoutSession, logger, now: () => new Date('2026-12-05T12:34:56Z') });
  return { router, query, logs, stripeCalls };
}

// Minimal driver: run the route's non-limiter handlers (limiters verified separately).
async function call(router, method, path, { body = {} } = {}) {
  const layers = router.stack.filter(l => l.route && l.route.methods[method]);
  const match = layers.map(l => ({ l, m: l.matchers[0](path) })).find(x => x.m);
  assert.ok(match, `no route for ${method} ${path}`);
  const res = { statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; } };
  const req = { params: match.m.params, body, ip: '1.2.3.4', headers: {} };
  // router-level middleware (headers) first
  for (const l of router.stack.filter(x => !x.route)) await new Promise(r => l.handle(req, res, r));
  const handlers = match.l.route.stack.map(s => s.handle).filter(h => h !== payLinkViewLimiter && h !== payLinkCheckoutLimiter);
  for (const h of handlers) await h(req, res, () => {});
  return res;
}

test('both routes use the strict per-IP limiters', () => {
  const find = (m) => router0.stack.find(l => l.route && l.route.methods[m]).route.stack.map(s => s.handle);
  const router0 = setup().router;
  assert.ok(find('get').includes(payLinkViewLimiter));
  assert.ok(find('post').includes(payLinkCheckoutLimiter));
});

test('GET: generic 404 for unknown token, with no-store + no-referrer', async () => {
  const { router } = setup();
  const res = await call(router, 'get', `/${'x'.repeat(43)}`);
  assert.equal(res.statusCode, 404);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  const res2 = await call(router, 'get', '/short');
  assert.deepEqual(res2.body, res.body, 'same body for malformed and unknown');
  assert.equal(res.body.success, false);
});

test('GET: client-safe payload, no override reason / internal notes / emails', async () => {
  const s = setup();
  const { token } = await mintPayToken(s.query, invRow.id, {});
  const res = await call(s.router, 'get', `/${token}`);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const b = res.body;
  assert.equal(b.invoiceNumber, 'INV-7');
  assert.equal(b.billedTo, 'Acme LLC');
  assert.equal(b.businessName, undefined);
  assert.deepEqual(b.manualEntryStarts, []);
  assert.equal(b.totalAmount, '150.25');
  assert.equal(b.paymentStatus, 'due');
  assert.equal(b.payable, true);
  const dump = JSON.stringify(b);
  for (const bad of [SECRET_REASON, 'Boss', 'SECRET-INTERNAL-NOTES', 'leak@example.com', 'cus_SECRET', 'setByName', token]) assert.ok(!dump.includes(bad), bad);
  assert.deepEqual(b.lineItems.actualHoursBreakdown.override, { applied: true });
});

test('GET: paid invoice reports paid and not payable', async () => {
  const s = setup({ invoice: { payment_status: 'paid' } });
  const { token } = await mintPayToken(s.query, invRow.id, {});
  const res = await call(s.router, 'get', `/${token}`);
  assert.equal(res.body.paymentStatus, 'paid');
  assert.equal(res.body.payable, false);
});

test('POST checkout: amount comes from the DB, a lying body is ignored', async () => {
  const s = setup();
  const { token } = await mintPayToken(s.query, invRow.id, {});
  const res = await call(s.router, 'post', `/${token}/checkout`, { body: { amount: 1, amountCents: 1, total_amount: '0.01', invoiceId: 'evil', price: 1 } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, url: 'https://checkout.stripe.test/c/1' });
  const p = s.stripeCalls[0];
  assert.equal(p.amountCents, 15025);
  assert.equal(p.invoiceId, invRow.id);
  assert.equal(p.invoiceNumber, 'INV-7');
  assert.equal(p.businessId, 'b1');
  assert.equal(p.successUrl, `https://romerotechsolutions.com/pay/${token}?paid=1`);
  assert.equal(p.cancelUrl, `https://romerotechsolutions.com/pay/${token}`);
  assert.ok(p.idempotencyKey && p.idempotencyKey.length <= 255);
  assert.ok(!p.idempotencyKey.includes(token), 'raw token is not used as idempotency key');
});

test('POST checkout: same click twice -> same idempotency key; different amount -> different', async () => {
  const s = setup();
  const { token } = await mintPayToken(s.query, invRow.id, {});
  await call(s.router, 'post', `/${token}/checkout`);
  await call(s.router, 'post', `/${token}/checkout`);
  assert.equal(s.stripeCalls[0].idempotencyKey, s.stripeCalls[1].idempotencyKey);
  assert.equal(s.stripeCalls[0].expiresAt, s.stripeCalls[1].expiresAt);
  const now = new Date('2026-12-05T12:34:56Z');
  assert.notEqual(checkoutIdempotencyKey({ invoiceId: 'a', amountCents: 100, token, now }), checkoutIdempotencyKey({ invoiceId: 'a', amountCents: 101, token, now }));
});

test('POST checkout: refuses paid / non-payable / unknown token and never calls Stripe', async () => {
  for (const [status, code] of [['paid', 409], ['comped', 409]]) {
    const s = setup({ invoice: { payment_status: status } });
    const { token } = await mintPayToken(s.query, invRow.id, {});
    const res = await call(s.router, 'post', `/${token}/checkout`);
    assert.equal(res.statusCode, code, status);
    assert.equal(s.stripeCalls.length, 0);
  }
  const s = setup();
  const res = await call(s.router, 'post', `/${'a'.repeat(43)}/checkout`);
  assert.equal(res.statusCode, 404);
  assert.equal(s.stripeCalls.length, 0);
});

test('POST checkout: Stripe failure gives a generic 502 without internals', async () => {
  const s = setup({ stripeImpl: async () => { throw new Error('sk_live_SECRET boom'); } });
  const { token } = await mintPayToken(s.query, invRow.id, {});
  const res = await call(s.router, 'post', `/${token}/checkout`);
  assert.equal(res.statusCode, 502);
  assert.ok(!JSON.stringify(res.body).includes('SECRET'));
});

test('logging: only the fingerprint, never the raw token', async () => {
  const s = setup({ stripeImpl: async () => { throw new Error('x'); } });
  const { token } = await mintPayToken(s.query, invRow.id, {});
  await call(s.router, 'get', `/${token}`);
  await call(s.router, 'post', `/${token}/checkout`);
  await call(s.router, 'get', `/${'b'.repeat(43)}`);
  assert.ok(s.logs.length > 0);
  assert.ok(!s.logs.join('\n').includes(token));
  assert.ok(!s.logs.join('\n').includes('b'.repeat(43)));
});

test('buildPublicInvoicePayload does not mutate the stored row', () => {
  const before = JSON.stringify(invRow);
  buildPublicInvoicePayload(invRow, { payable: true });
  assert.equal(JSON.stringify(invRow), before);
});

test('GET: individual is billed to the person, never the synthetic Individual: email name', async () => {
  const s = setup({ invoice: { is_individual: true, business_name: 'Individual: jane@example.com', client_first_name: 'Jane', client_last_name: 'Doe', service_request_id: 'sr1' } });
  const { token } = await mintPayToken(s.query, invRow.id, {});
  const res = await call(s.router, 'get', `/${token}`);
  assert.equal(res.body.billedTo, 'Jane Doe');
  const dump = JSON.stringify(res.body);
  assert.ok(!dump.includes('jane@example.com') && !/Individual:/.test(dump));
});

test('GET: individual without a name gets null billedTo (still no email)', () => {
  const p = buildPublicInvoicePayload({ ...invRow, is_individual: true, business_name: 'Individual: a@b.co' }, { payable: true });
  assert.equal(p.billedTo, null);
  assert.ok(!JSON.stringify(p).includes('a@b.co'));
});

test('GET: business billedTo is business name plus person; email-like names are dropped', () => {
  assert.equal(buildPublicInvoicePayload({ ...invRow, is_individual: false, client_first_name: 'Jane', client_last_name: 'Doe' }, { payable: true }).billedTo, 'Acme LLC (Jane Doe)');
  assert.equal(buildPublicInvoicePayload({ ...invRow, client_first_name: 'x@y.com', client_last_name: '' }, { payable: true }).billedTo, 'Acme LLC');
});

test('GET: manualEntryStarts are instants only', async () => {
  const s = setup({ invoice: { service_request_id: 'sr1', manualStarts: ['2026-12-01T10:00:00Z'] } });
  const { token } = await mintPayToken(s.query, invRow.id, {});
  const res = await call(s.router, 'get', `/${token}`);
  assert.deepEqual(res.body.manualEntryStarts, ['2026-12-01T10:00:00.000Z']);
});
