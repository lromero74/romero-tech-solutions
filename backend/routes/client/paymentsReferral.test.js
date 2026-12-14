import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../test-support/vapidEnv.js';
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy_key_for_unit_tests';
const { qualifyReferralAfterPayment, processChargeReversal } = await import('./payments.js');

const INV = '11111111-1111-1111-1111-111111111111';
const pi = (o = {}) => ({ id: 'pi_1', metadata: { invoiceId: INV }, ...o });
const quietLogger = () => { const errors = []; return { errors, error: (...a) => errors.push(a.join(' ')), warn() {}, info() {} }; };

test('qualify is called with the invoice id after a paid outcome', async () => {
  const calls = [];
  const getPm = async () => ({});
  const r = await qualifyReferralAfterPayment(pi(), { outcome: 'marked_paid' }, {
    pool: { query: async () => { throw new Error('no lookup needed'); } },
    qualify: async (_q, id, deps) => { calls.push([id, deps.getPaymentMethod === getPm]); return { granted: true }; },
    getPm, logger: quietLogger()
  });
  assert.deepEqual(r, { granted: true });
  assert.deepEqual(calls, [[INV, true]]);
});

test('invoice id falls back to the payment intent lookup (portal payments)', async () => {
  const seen = [];
  await qualifyReferralAfterPayment({ id: 'pi_9', metadata: {} }, { outcome: 'portal_paid' }, {
    pool: { query: async (sql, p) => { assert.match(sql, /stripe_payment_intent_id = \$1/); assert.deepEqual(p, ['pi_9']); return { rows: [{ id: INV }] }; } },
    qualify: async (_q, id) => { seen.push(id); }, logger: quietLogger()
  });
  assert.deepEqual(seen, [INV]);
});

test('non-paid outcomes do not qualify', async () => {
  let called = false;
  for (const outcome of ['amount_mismatch', 'currency_mismatch', 'no_invoice', 'duplicate_payment']) {
    await qualifyReferralAfterPayment(pi(), { outcome }, { pool: {}, qualify: async () => { called = true; }, logger: quietLogger() });
  }
  assert.equal(called, false);
});

test('a referral error never throws (payment processing is unaffected) and is logged', async () => {
  const logger = quietLogger();
  const r = await qualifyReferralAfterPayment(pi(), { outcome: 'marked_paid' }, { pool: {}, qualify: async () => { throw new Error('referral boom'); }, logger });
  assert.equal(r, null);
  assert.equal(logger.errors.length, 1);
  assert.match(logger.errors[0], /referral boom/);
});

const mkPool = (invoiceId) => ({ calls: [], async query(sql, p) { this.calls.push([sql, p]); return { rows: invoiceId ? [{ id: invoiceId }] : [] }; } });

test('charge.refunded resolves the invoice by charge/PI and voids with the event name', async () => {
  const pool = mkPool(INV); const voids = [];
  const r = await processChargeReversal({ object: 'charge', id: 'ch_1', payment_intent: 'pi_1', refunded: true },
    { pool, event: 'reward_voided_refund', reason: 'refunded', voidFn: async (_q, a) => { voids.push(a); return { voided: true }; } });
  assert.equal(r.outcome, 'processed');
  assert.deepEqual(pool.calls[0][1], ['ch_1', 'pi_1']);
  assert.deepEqual(voids, [{ invoiceId: INV, reason: 'refunded', event: 'reward_voided_refund' }]);
});

test('charge.dispute.created uses the dispute charge field; replays just call the idempotent void again', async () => {
  const pool = mkPool(INV); let n = 0;
  const args = { pool, event: 'reward_voided_dispute', reason: 'disputed', voidFn: async () => { n++; return { voided: false, reason: 'already_closed' }; } };
  const dispute = { object: 'dispute', id: 'dp_1', charge: 'ch_1', payment_intent: 'pi_1' };
  await processChargeReversal(dispute, args);
  await processChargeReversal(dispute, args);
  assert.equal(n, 2);
  assert.equal(pool.calls[0][1][0], 'ch_1');
});

test('unknown invoice is a no-op and never calls void', async () => {
  let called = false;
  const r = await processChargeReversal({ object: 'charge', id: 'ch_x', payment_intent: null }, { pool: mkPool(null), voidFn: async () => { called = true; } });
  assert.equal(r.outcome, 'no_invoice');
  assert.equal(called, false);
});
