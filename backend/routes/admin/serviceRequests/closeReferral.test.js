import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCloseHandler } from './lifecycle.js';

const ID = '3f2b8c1e-5a4d-4e7a-9b1c-0d2e3f4a5b61';
const user = { id: 'e1' };
const noTz = { initTimezone: async () => {} };

// Tier rows are Pacific wall-clock (see services/engagementPricing.test.js).
const row = (tier_name, tier_level, rate_multiplier, day_of_week, time_start, time_end) =>
  ({ tier_name, tier_level, rate_multiplier, day_of_week, time_start, time_end });
const TIERS = [];
for (let d = 0; d <= 6; d++) {
  TIERS.push(row('Emergency', 3, '2.00', d, '00:00:00', '08:00:00'));
  TIERS.push(row('Emergency', 3, '2.00', d, '22:00:00', '23:00:00'));
  TIERS.push(row('Emergency', 3, '2.00', d, '23:00:00', '00:00:00'));
}
for (let d = 1; d <= 5; d++) {
  TIERS.push(row('Standard', 1, '1.00', d, '08:00:00', '17:00:00'));
  TIERS.push(row('Premium', 2, '1.50', d, '17:00:00', '22:00:00'));
}
for (const d of [0, 6]) TIERS.push(row('Premium', 2, '1.50', d, '08:00:00', '22:00:00'));

// Saturday 2026-02-07 18:00 PST, 60 minutes, first engagement, offer $50 flat.
const START = new Date('2026-02-08T02:00:00Z');
const END = new Date(START.getTime() + 60 * 60000);
const OFFER = { enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true };


function mkPool({ insertThrows = false } = {}) {
  const log = [];
  const query = async (sql, params) => {
    log.push({ sql, params });
    if (/srs\.name AS status/.test(sql)) return { rows: [{ status: 'In Progress' }] };
    if (/FROM service_request_statuses\s+WHERE LOWER\(name\) = 'closed'/.test(sql)) return { rows: [{ id: 'st-closed' }] };
    if (/^\s*UPDATE service_requests/.test(sql)) return { rows: [{ id: ID, request_number: 'SR-1', closed_at: END }] };
    if (/UPDATE service_request_time_entries/.test(sql)) return { rowCount: 0, rows: [] };
    if (/INSERT INTO service_request_history/.test(sql)) return { rows: [] };
    if (/FROM service_request_closure_reasons/.test(sql)) return { rows: [{ reason_name: 'Complete' }] };
    if (/sr\.requested_duration_minutes/.test(sql)) {
      return { rows: [{ id: ID, request_number: 'SR-1', title: 't', business_id: 'b1', closed_at: END,
        requested_datetime: null, requested_duration_minutes: null, business_name: 'B', rate_category_id: 'rc' }] };
    }
    if (/FROM company_settings/.test(sql)) return { rows: [{ setting_key: 'invoice_due_days', setting_value: '30' }] };
    if (/SELECT business_id, client_id, pricing_override/.test(sql)) return { rows: [{ business_id: 'b1', client_id: 'c1', pricing_override: null }] };
    if (/hourly_rate_categories/.test(sql)) return { rows: [{ base_hourly_rate: '150', category_name: 'Standard' }] };
    if (/COUNT\(\*\) as count\s+FROM service_requests/.test(sql)) return { rows: [{ count: '2' }] }; // NOT a first engagement
    if (/system_settings/.test(sql)) return { rows: [{ setting_value: OFFER }] };
    if (/service_hour_rate_tiers/.test(sql)) return { rows: TIERS };
    if (/FROM service_request_time_entries/.test(sql) && /start_time/.test(sql)) return { rows: [{ start_time: START, end_time: END, is_manual: false }] };
    if (/FROM service_request_time_entries/.test(sql)) return { rows: [{ has_time: true }] };
    if (/COUNT\(\*\) as count FROM invoices/.test(sql)) return { rows: [{ count: '0' }] };
    if (/INSERT INTO invoices/.test(sql)) {
      if (insertThrows) throw new Error('insert boom');
      return { rows: [{ id: 'inv-1', invoice_number: 'INV-X-0001' }] };
    }
    if (/FROM businesses b\s+JOIN users u/.test(sql)) return { rows: [{ client_id: 'u1' }] };
    return { rows: [] };
  };
  return { log, query };
}

async function run({ reward = { id: 'rw1' }, claimResult = true, insertThrows = false, attachThrows = false } = {}) {
  const pool = mkPool({ insertThrows });
  const calls = [];
  const referral = {
    claimReferralReward: async (_q, rid, opts) => { calls.push(['claim', rid, opts.serviceRequestId]); return claimResult; },
    attachRewardToInvoice: async (_q, rid, inv) => { calls.push(['attach', rid, inv]); if (attachThrows) throw new Error('attach boom'); return true; },
    releaseReferralReward: async (_q, rid) => { calls.push(['release', rid]); return true; }
  };
  const res = { status(s) { res.code = s; return res; }, json(b) { res.body = b; return res; } };
  const req = { params: { id: ID }, user, body: { closureReasonId: 'cr1', resolutionSummary: 'All fixed up nicely' }, app: { get: () => undefined } };
  const pricingDeps = { ...noTz, getAvailableReferralReward: async () => reward };
  await makeCloseHandler(async () => pool, { pricingDeps, notify: () => {}, referral })(req, res);
  const insert = pool.log.find(l => /INSERT INTO invoices/.test(l.sql));
  return { res, calls, insert, breakdown: insert ? JSON.parse(insert.params[24]) : null, subtotal: insert?.params[15] };
}

test('reward claimed before the invoice INSERT and attached after; invoice is priced at the offer price', async () => {
  const r = await run();
  assert.equal(r.res.code, undefined);
  assert.equal(r.res.body.success, true);
  assert.deepEqual(r.calls, [['claim', 'rw1', ID], ['attach', 'rw1', 'inv-1']]);
  assert.equal(r.subtotal, 50);
  assert.equal(r.breakdown.override.source, 'referral');
  assert.equal(r.breakdown.override.rewardId, 'rw1');
});

test('lost claim race: invoice is created at list price with no discount and no attach', async () => {
  const r = await run({ claimResult: false });
  assert.equal(r.res.body.success, true);
  assert.deepEqual(r.calls, [['claim', 'rw1', ID]]);
  assert.equal(r.subtotal, 225); // Saturday-evening Premium 1.0h x 150 x 1.5
  assert.equal(r.breakdown.override.applied, false);
  assert.equal(r.breakdown.override.source ?? null, null);
});

test('invoice INSERT throws: reward is released and the close fails (never consumed without an invoice)', async () => {
  const r = await run({ insertThrows: true });
  assert.equal(r.res.code, 500);
  assert.deepEqual(r.calls, [['claim', 'rw1', ID], ['release', 'rw1']]);
});

test('attach failure after a successful INSERT keeps the reward consumed and the close succeeds', async () => {
  const r = await run({ attachThrows: true });
  assert.equal(r.res.body.success, true);
  assert.deepEqual(r.calls, [['claim', 'rw1', ID], ['attach', 'rw1', 'inv-1']]);
});

test('no reward available: close is unchanged and nothing referral-related is called', async () => {
  const r = await run({ reward: null });
  assert.equal(r.res.body.success, true);
  assert.deepEqual(r.calls, []);
  assert.equal(r.breakdown.override.applied, false);
});
