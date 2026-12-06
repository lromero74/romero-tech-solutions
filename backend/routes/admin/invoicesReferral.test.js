import { test } from 'node:test';
import assert from 'node:assert/strict';

const { applyReferralForStatusChange } = await import('./invoices.js');

const q = async () => ({ rows: [] });

test('marking an invoice paid qualifies the referral as a MANUAL payment attributed to the staff member', async () => {
  const calls = [];
  const out = await applyReferralForStatusChange(q, { invoiceId: 'inv1', paymentStatus: 'paid', actorId: 'emp-9' }, {
    qualify: async (queryFn, id, opts) => { calls.push(['qualify', id, opts]); return { granted: true }; },
    voidFn: async () => { calls.push(['void']); }
  });
  assert.deepEqual(calls, [['qualify', 'inv1', { manual: true, actorId: 'emp-9' }]]);
  assert.deepEqual(out, { granted: true });
});

test('moving an invoice away from paid (due/pending/failed/overdue/comped) voids its unused reward, never qualifies', async () => {
  for (const status of ['due', 'pending', 'failed', 'overdue', 'comped']) {
    const calls = [];
    await applyReferralForStatusChange(q, { invoiceId: 'inv1', paymentStatus: status, actorId: 'emp-9' }, {
      qualify: async () => { calls.push('qualify'); },
      voidFn: async (queryFn, args) => { calls.push(['void', args.invoiceId, args.event, args.reason]); }
    });
    assert.deepEqual(calls, [['void', 'inv1', 'reward_voided_status_change', `invoice payment status changed to ${status}`]]);
  }
});

test('a referral failure never throws into the status update (logged, returns null)', async () => {
  const out = await applyReferralForStatusChange(q, { invoiceId: 'inv1', paymentStatus: 'paid', actorId: null }, {
    qualify: async () => { throw new Error('db down'); }
  });
  assert.equal(out, null);
});
