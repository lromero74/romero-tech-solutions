import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../test-support/vapidEnv.js';
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy_key_for_unit_tests';
const { processPaymentIntentSucceeded } = await import('./payments.js');

const INV = '11111111-1111-1111-1111-111111111111';
const pi = (o = {}) => ({
  id: 'pi_1', amount_received: 15025, currency: 'usd', latest_charge: 'ch_1', payment_method: 'pm_1',
  payment_method_types: ['card'], metadata: { invoiceId: INV, invoiceNumber: 'INV-7', source: 'pay_link' }, ...o
});

// Fake DB with one invoice; interprets the three statement shapes used by the handler.
function fakePool({ total = '150.25', status = 'due', piOnInvoice = null } = {}) {
  const inv = { id: INV, invoice_number: 'INV-7', total_amount: total, payment_status: status, stripe_payment_intent_id: piOnInvoice, business_name: 'Acme', user_id: 'u1' };
  const calls = [];
  return {
    inv, calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/SET\s+payment_status = 'paid'[\s\S]*WHERE stripe_payment_intent_id = \$4/.test(sql)) { // legacy portal UPDATE
        if (inv.stripe_payment_intent_id === params[3]) { inv.payment_status = 'paid'; return { rows: [], rowCount: 1 }; }
        return { rows: [], rowCount: 0 };
      }
      if (/SET\s+payment_status = 'paid'[\s\S]*WHERE id = \$1/.test(sql)) { // guarded pay-link UPDATE
        const cents = Number(params[5]);
        const ok = params[0] === inv.id && inv.payment_status !== 'paid' && inv.payment_status !== 'comped'
          && Math.round(Number(inv.total_amount) * 100) === cents;
        if (!ok) return { rows: [], rowCount: 0 };
        inv.payment_status = 'paid'; inv.stripe_payment_intent_id = params[1];
        return { rows: [{ id: inv.id }], rowCount: 1 };
      }
      if (/FROM invoices i[\s\S]*JOIN users u/.test(sql)) {
        const hit = /i\.stripe_payment_intent_id = \$1/.test(sql) ? inv.stripe_payment_intent_id === params[0] : inv.id === params[0];
        return { rows: hit ? [{ ...inv }] : [] };
      }
      if (/FROM invoices WHERE id = \$1/.test(sql)) return { rows: params[0] === inv.id ? [{ ...inv }] : [] };
      throw new Error('unexpected sql: ' + sql);
    }
  };
}
const mkDeps = (pool) => { const notified = []; const warns = []; const errors = []; const alerts = []; return { pool, notified, warns, errors, alerts, notify: async (d) => { notified.push(d.id); }, alert: async (a) => { alerts.push(a); }, logger: { warn: (...a) => warns.push(a.join(' ')), info() {}, error: (...a) => errors.push(a.join(' ')) } }; };

test('pay_link PI with matching amount marks paid once and notifies once', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  const r = await processPaymentIntentSucceeded(pi(), deps);
  assert.equal(r.outcome, 'marked_paid');
  assert.equal(pool.inv.payment_status, 'paid');
  assert.equal(pool.inv.stripe_payment_intent_id, 'pi_1');
  assert.deepEqual(deps.notified, [INV]);
});

test('duplicate delivery is a no-op and does not error or re-notify', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  await processPaymentIntentSucceeded(pi(), deps);
  const r = await processPaymentIntentSucceeded(pi(), deps);
  assert.equal(r.outcome, 'already_paid');
  assert.deepEqual(deps.notified, [INV]);
});

test('wrong amount does NOT mark paid and warns loudly', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  const r = await processPaymentIntentSucceeded(pi({ amount_received: 100 }), deps);
  assert.equal(r.outcome, 'amount_mismatch');
  assert.equal(pool.inv.payment_status, 'due');
  assert.equal(deps.notified.length, 0);
  assert.ok(deps.warns.some(w => /MISMATCH/i.test(w) && w.includes(INV)));
});

test('non-usd currency does NOT mark paid', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  const r = await processPaymentIntentSucceeded(pi({ currency: 'eur' }), deps);
  assert.equal(r.outcome, 'currency_mismatch');
  assert.equal(pool.inv.payment_status, 'due');
});

test('unknown / malformed invoiceId metadata is ignored, never throws', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  assert.equal((await processPaymentIntentSucceeded(pi({ metadata: { source: 'pay_link', invoiceId: 'not-a-uuid' } }), deps)).outcome, 'no_invoice');
  assert.equal((await processPaymentIntentSucceeded(pi({ metadata: {} }), deps)).outcome, 'no_invoice');
  assert.equal((await processPaymentIntentSucceeded(pi({ metadata: { source: 'pay_link', invoiceId: '22222222-2222-2222-2222-222222222222' } }), deps)).outcome, 'no_invoice');
  assert.equal(pool.inv.payment_status, 'due');
});

test('comped invoice is never marked paid by a pay-link PI', async () => {
  const pool = fakePool({ status: 'comped' }); const deps = mkDeps(pool);
  await processPaymentIntentSucceeded(pi(), deps);
  assert.equal(pool.inv.payment_status, 'comped');
});

test('portal path unchanged: PI already stored on the invoice uses the legacy UPDATE and notifies', async () => {
  const pool = fakePool({ piOnInvoice: 'pi_portal' }); const deps = mkDeps(pool);
  const r = await processPaymentIntentSucceeded(pi({ id: 'pi_portal', metadata: { invoiceId: INV, userId: 'u1' } }), deps);
  assert.equal(r.outcome, 'portal_paid');
  assert.equal(pool.inv.payment_status, 'paid');
  assert.deepEqual(deps.notified, [INV]);
  assert.ok(pool.calls[0].sql.includes('WHERE stripe_payment_intent_id = $4'));
  assert.deepEqual(pool.calls[0].params, ['ch_1', 'card', 'pm_1', 'pi_portal']);
});

test('portal PI with no matching row and no metadata does nothing (legacy behavior)', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  const r = await processPaymentIntentSucceeded(pi({ id: 'pi_x', metadata: {} }), deps);
  assert.equal(r.outcome, 'no_invoice');
  assert.equal(pool.inv.payment_status, 'due');
});

test('SAME pi redelivered after paid stays silent (no error log, no alert)', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  await processPaymentIntentSucceeded(pi(), deps);
  const r = await processPaymentIntentSucceeded(pi(), deps);
  assert.equal(r.outcome, 'already_paid');
  assert.equal(deps.errors.length, 0);
  assert.equal(deps.alerts.length, 0);
});

test('DIFFERENT pi on an already-paid invoice logs DUPLICATE PAYMENT, alerts admins, leaves DB untouched', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  await processPaymentIntentSucceeded(pi(), deps);
  const r = await processPaymentIntentSucceeded(pi({ id: 'pi_2' }), deps);
  assert.equal(r.outcome, 'duplicate_payment');
  assert.equal(pool.inv.stripe_payment_intent_id, 'pi_1');
  assert.deepEqual(deps.notified, [INV]);
  assert.ok(deps.errors.some(e => e.includes('DUPLICATE PAYMENT') && e.includes('pi=pi_2') && e.includes(`invoice=${INV}`) && e.includes('pi=pi_1') && e.includes('refund needed')));
  assert.equal(deps.alerts.length, 1);
  assert.equal(deps.alerts[0].reason, 'duplicate_payment');
});

test('amount mismatch (money taken, not marked paid) raises payment attention', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  await processPaymentIntentSucceeded(pi({ amount_received: 100 }), deps);
  await processPaymentIntentSucceeded(pi({ id: 'pi_3', amount_received: 999 }), deps);
  assert.equal(deps.alerts.length, 2);
  assert.ok(deps.alerts.every(a => a.reason === 'amount_mismatch'));
  assert.ok(deps.errors.length >= 2);
});

test('currency mismatch raises payment attention', async () => {
  const pool = fakePool(); const deps = mkDeps(pool);
  await processPaymentIntentSucceeded(pi({ currency: 'eur' }), deps);
  assert.equal(deps.alerts.length, 1);
  assert.equal(deps.alerts[0].reason, 'currency_mismatch');
  assert.ok(deps.errors.some(e => e.includes('PAYMENT ATTENTION')));
});

test('a throwing alert never breaks webhook handling', async () => {
  const pool = fakePool(); const deps = mkDeps(pool); deps.alert = async () => { throw new Error('boom'); };
  const r = await processPaymentIntentSucceeded(pi({ amount_received: 1 }), deps);
  assert.equal(r.outcome, 'amount_mismatch');
});
