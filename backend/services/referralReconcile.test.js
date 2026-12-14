import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { logger } from '../utils/logger.js';
import { reconcileOrphanedClaims, ORPHAN_CLAIM_MINUTES } from './referralReconcile.js';
import { getAvailableReferralReward } from './referralService.js';

beforeEach(() => { mock.method(logger, 'warn', () => {}); });
afterEach(() => { mock.restoreAll(); });

function makeDb(handlers = []) {
  const calls = [];
  const queryFn = async (sql, params = []) => {
    const flat = sql.replace(/\s+/g, ' ');
    calls.push({ sql: flat, params });
    for (const [needle, fn] of handlers) {
      if (flat.includes(needle)) { const out = typeof fn === 'function' ? await fn(params, flat) : fn; return Array.isArray(out) ? { rows: out } : out; }
    }
    if (flat.includes('INSERT INTO referral_audit')) return { rows: [] };
    throw new Error(`unexpected SQL: ${flat.slice(0, 120)}`);
  };
  const where = (n) => calls.filter((c) => c.sql.includes(n));
  const audits = () => where('INSERT INTO referral_audit').map((c) => ({ event: c.params[2], actorType: c.params[3], details: JSON.parse(c.params[5]) }));
  return { queryFn, calls, where, audits };
}
const orphan = (o = {}) => ({ id: 'rw1', referral_id: 'rf1', consumed_service_request_id: 'sr1', ...o });

test('threshold is 10 minutes and is passed as a parameter', async () => {
  assert.equal(ORPHAN_CLAIM_MINUTES, 10);
  const db = makeDb([['FROM referral_rewards WHERE status', []]]);
  const r = await reconcileOrphanedClaims(db.queryFn, { userId: 'u1' });
  assert.deepEqual(r, { attached: 0, released: 0, skipped: 0 });
  assert.deepEqual(db.calls[0].params, [10, 'u1']);
  assert.match(db.calls[0].sql, /status = 'consumed' AND consumed_invoice_id IS NULL/);
});

test('an invoice exists for the claimed request: finalize consumed_invoice_id, never release', async () => {
  const db = makeDb([
    ['FROM referral_rewards WHERE status', [orphan()]],
    ['FROM invoices WHERE service_request_id', [{ id: 'inv9' }]],
    ['SET consumed_invoice_id', [{ id: 'rw1', referral_id: 'rf1' }]]
  ]);
  const r = await reconcileOrphanedClaims(db.queryFn);
  assert.deepEqual(r, { attached: 1, released: 0, skipped: 0 });
  assert.deepEqual(db.where('SET consumed_invoice_id')[0].params, ['rw1', 'inv9']);
  assert.equal(db.where("SET status = 'available'").length, 0);
  assert.deepEqual(db.audits().map((a) => a.event), ['reward_reconciled_attached']);
  assert.equal(db.audits()[0].details.invoiceId, 'inv9');
});

test('no invoice for the claimed request: release to available, audited, guarded atomically', async () => {
  const db = makeDb([
    ["SET status = 'available'", [{ id: 'rw1', referral_id: 'rf1' }]],
    ['FROM referral_rewards WHERE status', [orphan()]],
    ['FROM invoices WHERE service_request_id', []]
  ]);
  const r = await reconcileOrphanedClaims(db.queryFn);
  assert.deepEqual(r, { attached: 0, released: 1, skipped: 0 });
  const rel = db.where("SET status = 'available'")[0].sql;
  assert.match(rel, /consumed_invoice_id IS NULL/);
  assert.match(rel, /NOT EXISTS \(SELECT 1 FROM invoices/);
  assert.deepEqual(db.audits().map((a) => a.event), ['reward_reconciled_released']);
});

test('lost race (guarded UPDATE matches 0 rows) writes no audit and counts as skipped', async () => {
  const db = makeDb([
    ["SET status = 'available'", []],
    ['FROM referral_rewards WHERE status', [orphan()]],
    ['FROM invoices WHERE service_request_id', []]
  ]);
  assert.deepEqual(await reconcileOrphanedClaims(db.queryFn), { attached: 0, released: 0, skipped: 1 });
  assert.equal(db.audits().length, 0);
});

test('claim with no service request id cannot be matched to an invoice: left alone, never released', async () => {
  const db = makeDb([['FROM referral_rewards WHERE status', [orphan({ consumed_service_request_id: null })]]]);
  assert.deepEqual(await reconcileOrphanedClaims(db.queryFn), { attached: 0, released: 0, skipped: 1 });
  assert.equal(db.where("SET status = 'available'").length, 0);
});

test('getAvailableReferralReward reconciles that user first and a reconcile failure never breaks the lookup', async () => {
  const settings = ['FROM system_settings', [{ setting_value: { enabled: true, holdDays: 14, rewardExpiryDays: 365, maxAvailableRewardsPerReferrer: 3, maxLifetimeRewardsPerReferrer: null } }]];
  const db = makeDb([settings, ["SET status = 'available'", [{ id: 'rw1', referral_id: 'rf1' }]], ['FROM referral_rewards WHERE status', [orphan()]],
    ['FROM invoices WHERE service_request_id', []], ["SET status = 'expired'", []], ['FROM referral_rewards w JOIN referrals r', []]]);
  await getAvailableReferralReward(db.queryFn, 'u1');
  assert.deepEqual(db.audits().map((a) => a.event), ['reward_reconciled_released']);
  const broken = makeDb([settings, ['FROM referral_rewards WHERE status', () => { throw new Error('boom'); }], ["SET status = 'expired'", []], ['FROM referral_rewards w JOIN referrals r', []]]);
  assert.equal(await getAvailableReferralReward(broken.queryFn, 'u1'), null);
});
