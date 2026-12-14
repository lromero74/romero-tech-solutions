import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMinutes,
  computeBillableMinutes,
  computeEngagementCost,
  computeCostEstimate,
  normalizeOffer,
  validateFirstEngagementOfferInput,
  getFirstEngagementOffer,
  saveFirstEngagementOffer,
  getBaseRateForBusiness,
  isFirstEngagement,
  computeRequestPricing,
  getReferralOverrideForClient,
  applyReferralToEstimate,
  referralSaves,
  validatePricingOverrideInput,
  normalizeStoredOverride,
  toAdminOverride
} from './engagementPricing.js';

// ---------------------------------------------------------------------------
// Fixture: tier rows are PACIFIC WALL-CLOCK (day_of_week 0 = Sunday).
//   Standard  (1.0): Mon-Fri 08:00-17:00
//   Premium   (1.5): Mon-Fri 17:00-22:00, Sat/Sun 08:00-22:00
//   Emergency (2.0): every day 00:00-08:00 and 22:00-24:00
// The 23:00-24:00 slot is stored with time_end = '00:00:00' (data quirk).
// A minute that matches no row falls back to Standard 1.0.
// ---------------------------------------------------------------------------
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
for (const d of [0, 6]) {
  TIERS.push(row('Premium', 2, '1.50', d, '08:00:00', '22:00:00'));
}

const OFFER = { enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true };
const MIN = 60000;
const z = (iso) => new Date(iso);
// Saturday 2026-02-07 18:00 PST == 2026-02-08T02:00:00Z (Sunday in UTC!)
const SAT_6PM_PST = z('2026-02-08T02:00:00Z');
const entryFrom = (start, minutes) => ({ start, end: new Date(start.getTime() + minutes * MIN) });
const cost = (minutes, { first, offer = OFFER, start = SAT_6PM_PST, base = 150, taxRate } = {}) =>
  computeEngagementCost({
    entries: [entryFrom(start, minutes)],
    tiers: TIERS,
    baseRate: base,
    isFirstEngagement: first,
    offer,
    taxRate
  });

// ----------------------------- classification ------------------------------

test('Saturday 6pm PST (02:00Z Sunday) is Premium, not UTC-Sunday Emergency', () => {
  // Sanity: this is the bug. The UTC calendar says Sunday 02:00 => Emergency.
  assert.equal(SAT_6PM_PST.getUTCDay(), 0);
  const r = classifyMinutes(SAT_6PM_PST, new Date(SAT_6PM_PST.getTime() + 60 * MIN), TIERS);
  assert.deepEqual(r.minutesByTier, { Premium: 60 });
  assert.equal(r.totalMinutes, 60);
});

test('Saturday 6pm PDT in July is Premium', () => {
  const start = z('2026-07-11T01:00:00Z'); // 18:00 PDT Saturday
  const r = classifyMinutes(start, new Date(start.getTime() + 60 * MIN), TIERS);
  assert.deepEqual(r.minutesByTier, { Premium: 60 });
});

test('window crossing Saturday 22:00 splits Premium then Emergency (ordered blocks)', () => {
  const start = z('2026-02-08T05:30:00Z'); // Sat 21:30 PST
  const r = classifyMinutes(start, new Date(start.getTime() + 60 * MIN), TIERS);
  assert.deepEqual(r.minutesByTier, { Premium: 30, Emergency: 30 });
  assert.deepEqual(r.blocks.map(b => [b.tierName, b.multiplier, b.minutes]), [
    ['Premium', 1.5, 30],
    ['Emergency', 2, 30]
  ]);
});

test('23:00-24:00 slot (time_end 00:00:00) is matched as end of day', () => {
  const start = z('2026-02-07T07:30:00Z'); // Fri 23:30 PST
  const r = classifyMinutes(start, new Date(start.getTime() + 15 * MIN), TIERS);
  assert.deepEqual(r.minutesByTier, { Emergency: 15 });
});

test('a window crossing midnight Fri->Sat PST stays Emergency across the 00:00 time_end', () => {
  const start = z('2026-02-07T07:45:00Z'); // Fri 23:45 PST
  const r = classifyMinutes(start, new Date(start.getTime() + 30 * MIN), TIERS);
  assert.deepEqual(r.minutesByTier, { Emergency: 30 });
});

test('CLAUDE.md DST fixtures: 00:30 Sunday winter and summer are the same Pacific slot', () => {
  for (const iso of ['2026-02-08T08:30:00Z', '2026-07-12T07:30:00Z']) {
    const s = z(iso);
    const r = classifyMinutes(s, new Date(s.getTime() + 15 * MIN), TIERS);
    assert.deepEqual(r.minutesByTier, { Emergency: 15 }, iso);
  }
});

test('Sunday 07:30 -> 08:30 Pacific is Emergency then Premium in both PST and PDT', () => {
  for (const iso of ['2026-02-08T15:30:00Z', '2026-07-12T14:30:00Z']) {
    const s = z(iso);
    const r = classifyMinutes(s, new Date(s.getTime() + 60 * MIN), TIERS);
    assert.deepEqual(r.minutesByTier, { Emergency: 30, Premium: 30 }, iso);
  }
});

test('window across the spring-forward gap (2026-03-08) is classified on Pacific wall clock', () => {
  const s = z('2026-03-08T09:30:00Z'); // 01:30 PST; +60min = 03:30 PDT
  const r = classifyMinutes(s, new Date(s.getTime() + 60 * MIN), TIERS);
  assert.deepEqual(r.minutesByTier, { Emergency: 60 });
});

test('minute with no matching tier row falls back to Standard 1.0', () => {
  const r = classifyMinutes(SAT_6PM_PST, new Date(SAT_6PM_PST.getTime() + 15 * MIN), []);
  assert.deepEqual(r.minutesByTier, { Standard: 15 });
  assert.equal(r.blocks[0].multiplier, 1);
});

// ------------------------------- rounding ----------------------------------

test('computeBillableMinutes: minimum 1 hour, ceil to 15-minute blocks', () => {
  const table = [[0, 60], [1, 60], [40, 60], [59, 60], [60, 60], [61, 75], [75, 75], [76, 90],
    [90, 90], [119, 120], [120, 120], [121, 135]];
  for (const [actual, billable] of table) {
    assert.equal(computeBillableMinutes(actual), billable, `actual ${actual}`);
  }
  assert.equal(computeBillableMinutes(60.5), 75);
});

// --------------------------- first engagement ------------------------------

test('first engagement, Saturday 6pm PT, base 150, offer $50 + flat later hours', () => {
  assert.equal(cost(60, { first: true }).total, 50);
  assert.equal(cost(90, { first: true }).total, 125);
  assert.equal(cost(61, { first: true }).total, 87.5); // 61 -> 75 min
  assert.equal(cost(30, { first: true }).total, 50);   // minimum 1 hour
  assert.equal(cost(61, { first: true }).billableMinutes, 75);
});

test('the same visit as a second engagement is Premium 1.5x', () => {
  assert.equal(cost(60, { first: false }).total, 225);
  assert.equal(cost(90, { first: false }).total, 337.5);
  assert.equal(cost(30, { first: false }).total, 225); // min 1h
  assert.equal(cost(60, { first: false }).firstEngagement.applied, false);
});

test('offer disabled: a first engagement is priced like any other engagement', () => {
  const r = cost(60, { first: true, offer: { ...OFFER, enabled: false } });
  assert.equal(r.total, 225);
  assert.equal(r.firstEngagement.applied, false);
  assert.equal(r.firstHourDiscount, undefined);
});

test('offer price 0: free first hour, later hours flat at base rate', () => {
  const free = { enabled: true, firstHourPrice: 0, laterHoursAtBaseRate: true };
  assert.equal(cost(60, { first: true, offer: free }).total, 0);
  assert.equal(cost(90, { first: true, offer: free }).total, 75);
});

test('laterHoursAtBaseRate=false: later hours are tier-weighted', () => {
  const tiered = { enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: false };
  assert.equal(cost(90, { first: true, offer: tiered }).total, 162.5); // 50 + 0.5h * 225
  // Sat 21:00 -> 23:00 PST: Premium hour then Emergency hour
  const s = z('2026-02-08T05:00:00Z');
  assert.equal(cost(120, { first: true, offer: tiered, start: s }).total, 350);  // 50 + 300
  assert.equal(cost(120, { first: true, start: s }).total, 200);                  // 50 + 150 flat
  assert.equal(cost(120, { first: false, start: s }).total, 525);                 // 225 + 300
});

test('first hour costs exactly the offer price in Emergency slots too', () => {
  const s = z('2026-02-08T06:00:00Z'); // Sat 22:00 PST, Emergency
  assert.equal(cost(60, { first: true, start: s }).total, 50);
  assert.equal(cost(60, { first: false, start: s }).total, 300);
});

test('multi-entry: minimum extends the LAST entry timeline and is tier-classified', () => {
  const a = entryFrom(SAT_6PM_PST, 20);                       // Sat 18:00-18:20 PST
  const b = entryFrom(z('2026-02-08T03:00:00Z'), 20);         // Sat 19:00-19:20 PST
  const r = computeEngagementCost({ entries: [a, b], tiers: TIERS, baseRate: 150, isFirstEngagement: false, offer: OFFER });
  assert.equal(r.actualMinutes, 40);
  assert.equal(r.billableMinutes, 60);
  assert.deepEqual(r.tierBreakdown.Premium.minutes, 60);
  assert.equal(r.total, 225);

  // Last entry ends right at the Premium->Emergency boundary: the extension is Emergency.
  const c = entryFrom(SAT_6PM_PST, 30);                       // 18:00-18:30
  const d = entryFrom(z('2026-02-08T05:50:00Z'), 10);         // 21:50-22:00
  const r2 = computeEngagementCost({ entries: [c, d], tiers: TIERS, baseRate: 150, isFirstEngagement: false, offer: OFFER });
  assert.equal(r2.tierBreakdown.Premium.minutes, 40);
  assert.equal(r2.tierBreakdown.Emergency.minutes, 20);
  assert.equal(r2.total, 250); // 40/60*225 + 20/60*300
});

test('tax is applied on the post-offer total', () => {
  const r = cost(60, { first: false, taxRate: 0.1 });
  assert.equal(r.total, 225);
  assert.equal(r.taxAmount, 22.5);
  assert.equal(r.totalWithTax, 247.5);
  const none = cost(60, { first: false });
  assert.equal(none.taxAmount, 0);
  assert.equal(none.totalWithTax, 225);
});

test('no entries means nothing to bill (cannot classify a timeline)', () => {
  const r = computeEngagementCost({ entries: [], tiers: TIERS, baseRate: 150, isFirstEngagement: true, offer: OFFER });
  assert.equal(r.billableMinutes, 0);
  assert.equal(r.total, 0);
});

// ------------------------ legacy output fields ----------------------------

test('legacy fields: firstHourDiscount = listTotal - total, comp breakdown keeps its shape', () => {
  const r = cost(60, { first: true });
  assert.equal(r.listTotal, 225);
  assert.equal(r.firstHourDiscount, 175);
  assert.deepEqual(r.firstHourCompBreakdown, [
    { tierName: 'Premium', multiplier: 1.5, hours: 1, discount: 225 }
  ]);
  assert.deepEqual(r.firstEngagement, {
    applied: true, firstHourPrice: 50, laterHourRate: 150, listTotal: 225, savings: 175
  });
  assert.equal(r.waivedMinutes, 60);
  assert.equal(r.firstHourCharge, 50);
});

test('legacy comp breakdown splits a first hour that straddles two tiers', () => {
  const s = z('2026-02-08T05:30:00Z'); // Sat 21:30 PST
  const r = cost(90, { first: true, start: s });
  assert.deepEqual(r.firstHourCompBreakdown, [
    { tierName: 'Premium', multiplier: 1.5, hours: 0.5, discount: 112.5 },
    { tierName: 'Emergency', multiplier: 2, hours: 0.5, discount: 150 }
  ]);
  // list: 0.5*225 + 1*300 = 412.5 ; total: 50 + 0.5*150 = 125
  assert.equal(r.listTotal, 412.5);
  assert.equal(r.total, 125);
  assert.equal(r.firstHourDiscount, 287.5);
});

test('not-first: no discount fields, waived 0, billed tiers == full breakdown', () => {
  const r = cost(60, { first: false });
  assert.equal(r.firstHourDiscount, undefined);
  assert.equal(r.firstHourCompBreakdown, undefined);
  assert.equal(r.waivedMinutes, 0);
  assert.equal(r.firstHourCharge, 0);
  assert.deepEqual(r.billedTiers.map(t => [t.tierName, t.minutes, t.cost]), [['Premium', 60, 225]]);
});

test('billedTiers excludes the first hour and prices flat later hours at base rate', () => {
  const r = cost(90, { first: true });
  assert.deepEqual(r.billedTiers.map(t => [t.tierName, t.multiplier, t.minutes, t.rate, t.cost]),
    [['Standard', 1, 30, 150, 75]]);
  assert.equal(r.firstHourCharge + r.billedTiers.reduce((s, t) => s + t.cost, 0), r.total);
});

test('computeCostEstimate keeps the legacy estimate shape', () => {
  const e = computeCostEstimate({
    startUtc: SAT_6PM_PST, durationMinutes: 90, tiers: TIERS, baseRate: 150,
    categoryName: 'Standard', isFirstEngagement: true, offer: OFFER
  });
  assert.equal(e.baseRate, 150);
  assert.equal(e.rateCategoryName, 'Standard');
  assert.equal(e.durationHours, 1.5);
  assert.equal(e.total, 125);
  assert.equal(e.subtotal, 337.5);
  assert.equal(e.firstHourDiscount, 212.5);
  assert.equal(e.isFirstRequest, true);
  assert.deepEqual(e.breakdown, [{ tierName: 'Premium', multiplier: 1.5, hours: 1.5, cost: 337.5 }]);
  assert.equal(e.billableMinutes, 90);
});

// ------------------------------ offer settings ------------------------------

test('normalizeOffer: valid, clamps price, rejects wrong types', () => {
  assert.deepEqual(normalizeOffer(OFFER), { ok: true, offer: OFFER });
  assert.equal(normalizeOffer({ ...OFFER, firstHourPrice: 99999 }).offer.firstHourPrice, 10000);
  assert.equal(normalizeOffer({ ...OFFER, firstHourPrice: -5 }).offer.firstHourPrice, 0);
  assert.equal(normalizeOffer({ ...OFFER, firstHourPrice: '50' }).ok, false);
  assert.equal(normalizeOffer({ ...OFFER, enabled: 'yes' }).ok, false);
  assert.equal(normalizeOffer({ ...OFFER, laterHoursAtBaseRate: 1 }).ok, false);
  assert.equal(normalizeOffer(null).ok, false);
  assert.equal(normalizeOffer({ ...OFFER, firstHourPrice: NaN }).ok, false);
});

test('getFirstEngagementOffer reads system_settings key first_engagement_offer', async () => {
  const calls = [];
  const q = async (sql, params) => { calls.push([sql, params]); return { rows: [{ setting_value: OFFER }] }; };
  assert.deepEqual(await getFirstEngagementOffer(q), OFFER);
  assert.match(calls[0][0], /system_settings/);
  assert.deepEqual(calls[0][1], ['first_engagement_offer']);
});

test('getFirstEngagementOffer: missing or invalid row -> disabled, with a warning', async () => {
  const warn = mock.method(console, 'warn', () => {});
  try {
    const off = { enabled: false, firstHourPrice: 0, laterHoursAtBaseRate: false };
    assert.deepEqual(await getFirstEngagementOffer(async () => ({ rows: [] })), off);
    assert.deepEqual(await getFirstEngagementOffer(async () => ({ rows: [{ setting_value: { enabled: 'x' } }] })), off);
    assert.deepEqual(await getFirstEngagementOffer(async () => ({ rows: [{ setting_value: '{bad' }] })), off);
    assert.equal(warn.mock.callCount(), 3);
  } finally {
    warn.mock.restore();
  }
});

test('getFirstEngagementOffer accepts a JSON string value and clamps', async () => {
  const q = async () => ({ rows: [{ setting_value: JSON.stringify({ ...OFFER, firstHourPrice: 20000 }) }] });
  assert.equal((await getFirstEngagementOffer(q)).firstHourPrice, 10000);
});

test('validateFirstEngagementOfferInput: strict types, range, cents, no extra keys', () => {
  assert.deepEqual(validateFirstEngagementOfferInput(OFFER), { ok: true, value: OFFER });
  assert.equal(validateFirstEngagementOfferInput({ ...OFFER, firstHourPrice: 0 }).ok, true);
  assert.equal(validateFirstEngagementOfferInput({ ...OFFER, firstHourPrice: 10000 }).ok, true);
  assert.equal(validateFirstEngagementOfferInput({ ...OFFER, firstHourPrice: 49.99 }).ok, true);
  for (const bad of [
    { ...OFFER, firstHourPrice: -1 },
    { ...OFFER, firstHourPrice: 10000.01 },
    { ...OFFER, firstHourPrice: 49.999 },
    { ...OFFER, firstHourPrice: '50' },
    { ...OFFER, firstHourPrice: Infinity },
    { ...OFFER, enabled: 'true' },
    { ...OFFER, laterHoursAtBaseRate: null },
    { ...OFFER, extra: 1 },
    { enabled: true, firstHourPrice: 50 },
    null, 'x', [], 5
  ]) {
    const r = validateFirstEngagementOfferInput(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(Array.isArray(r.errors) && r.errors.length > 0);
  }
});

test('saveFirstEngagementOffer rejects invalid input without touching the DB, upserts valid input', async () => {
  let called = 0;
  const q = async (sql, params) => { called++; return { rows: [{ setting_key: 'first_engagement_offer', setting_value: JSON.parse(params[0]) }] }; };
  const bad = await saveFirstEngagementOffer(q, { ...OFFER, extra: 1 });
  assert.equal(bad.ok, false);
  assert.equal(called, 0);
  const good = await saveFirstEngagementOffer(q, OFFER);
  assert.equal(good.ok, true);
  assert.equal(called, 1);
  assert.deepEqual(good.value, OFFER);
});

// --------------------------- base rate / first check ------------------------

test('getBaseRateForBusiness: business category first, then DEFAULT category, never 75', async () => {
  const seen = [];
  const q = async (sql, params) => {
    seen.push(sql);
    if (/FROM businesses/.test(sql)) return { rows: [{ base_hourly_rate: '200.00', category_name: 'Premium Client' }] };
    return { rows: [] };
  };
  assert.deepEqual(await getBaseRateForBusiness(q, 'b1'),
    { baseRate: 200, categoryName: 'Premium Client', source: 'business_category' });

  const q2 = async (sql) => /FROM businesses/.test(sql)
    ? { rows: [{ base_hourly_rate: null, category_name: null }] }
    : { rows: [{ base_hourly_rate: '150.00', category_name: 'Standard' }] };
  const r = await getBaseRateForBusiness(q2, 'b2');
  assert.deepEqual(r, { baseRate: 150, categoryName: 'Standard', source: 'default_category' });

  const q3 = async (sql) => {
    if (/is_default = true/.test(sql)) { assert.match(sql, /is_active = true/); }
    return /FROM businesses/.test(sql) ? { rows: [] } : { rows: [{ base_hourly_rate: '150', category_name: 'Standard' }] };
  };
  assert.equal((await getBaseRateForBusiness(q3, 'nope')).baseRate, 150);
});

test('getBaseRateForBusiness fails loudly when there is no default category', async () => {
  const q = async () => ({ rows: [] });
  await assert.rejects(() => getBaseRateForBusiness(q, 'b1'), /default.*rate category/i);
});

test('isFirstEngagement: single previous-non-cancelled check, by request id or createdAt', async () => {
  const calls = [];
  const mk = (count) => async (sql, params) => { calls.push([sql, params]); return { rows: [{ count: String(count) }] }; };
  assert.equal(await isFirstEngagement(mk(0), 'c1', { serviceRequestId: 'sr1' }), true);
  assert.equal(await isFirstEngagement(mk(2), 'c1', { serviceRequestId: 'sr1' }), false);
  assert.deepEqual(calls[0][1], ['c1', 'sr1']);
  assert.match(calls[0][0], /Cancelled/);
  assert.match(calls[0][0], /soft_delete = false/);
  const at = new Date('2026-01-01T00:00:00Z');
  assert.equal(await isFirstEngagement(mk(0), 'c1', { createdAt: at }), true);
  assert.deepEqual(calls[2][1], ['c1', at]);
  await assert.rejects(() => isFirstEngagement(mk(0), 'c1', {}), /serviceRequestId|createdAt/);
});

test('computeRequestPricing wires rate, first check, offer, tiers and entries together', async () => {
  const q = async (sql) => {
    if (/FROM service_requests WHERE id/.test(sql) && /business_id/.test(sql)) return { rows: [{ business_id: 'b1', client_id: 'c1' }] };
    if (/FROM businesses/.test(sql)) return { rows: [{ base_hourly_rate: '150.00', category_name: 'Standard' }] };
    if (/COUNT\(\*\)/.test(sql)) return { rows: [{ count: '0' }] };
    if (/system_settings/.test(sql)) return { rows: [{ setting_value: OFFER }] };
    if (/service_hour_rate_tiers/.test(sql)) return { rows: TIERS };
    if (/service_request_time_entries/.test(sql)) return { rows: [{ start_time: SAT_6PM_PST, end_time: new Date(SAT_6PM_PST.getTime() + 90 * MIN) }] };
    throw new Error(`unexpected sql: ${sql}`);
  };
  const out = await computeRequestPricing(q, 'sr1', { deps: { initTimezone: async () => {} } });
  assert.equal(out.isFirst, true);
  assert.equal(out.rate.baseRate, 150);
  assert.equal(out.result.total, 125);
  const none = await computeRequestPricing(async () => ({ rows: [] }), 'missing', { deps: { initTimezone: async () => {} } });
  assert.equal(none, null);
});

// ------------------------ per-request pricing override ---------------------

const OWNER = { firstHourPrice: 0, laterHourRate: 150, reason: 'site said first hour free' };
const ocost = (minutes, override, opts = {}) =>
  computeEngagementCost({
    entries: [entryFrom(opts.start || SAT_6PM_PST, minutes)], tiers: TIERS, baseRate: 150,
    isFirstEngagement: !!opts.first, offer: opts.offer ?? OFFER, override
  });

test('owner scenario: first hour waived, later hours flat $150, no time-slot multiplier', () => {
  const r90 = ocost(90, OWNER);
  assert.equal(r90.total, 75);
  assert.equal(r90.firstHourCharge, 0);
  assert.equal(r90.override.applied, true);
  assert.equal(r90.override.reason, 'site said first hour free');
  assert.equal(r90.billedTiers.length, 1);
  assert.equal(r90.billedTiers[0].tierName, 'Standard');
  assert.equal(r90.billedTiers[0].rate, 150);
  assert.equal(r90.billedTiers[0].cost, 75);
  assert.equal(ocost(61, OWNER).total, 37.5); // 61 -> 75 billable minutes
  assert.equal(ocost(61, OWNER).billableMinutes, 75);
});

test('override applies on a NON-first engagement and with the offer disabled', () => {
  assert.equal(ocost(90, OWNER, { first: false }).total, 75);
  assert.equal(ocost(90, OWNER, { first: true, offer: { ...OFFER, enabled: false } }).total, 75);
});

test('30-minute job: 1-hour minimum, nothing in later hours', () => {
  const r = ocost(30, { firstHourPrice: 40, laterHourRate: 150 });
  assert.equal(r.total, 40);
  assert.deepEqual(r.billedTiers, []);
});

test('only first-hour override: later hours follow the normal rule', () => {
  const o = { firstHourPrice: 20, laterHourRate: null, reason: 'x' };
  assert.equal(ocost(90, o, { first: false }).total, 20 + 30 * 150 * 1.5 / 60); // Premium later
  assert.equal(ocost(90, o, { first: true }).total, 20 + 75);                    // offer flat later
});

test('only later-rate override: first hour follows the normal rule (offer or slot rate)', () => {
  const o = { firstHourPrice: null, laterHourRate: 100, reason: 'x' };
  assert.equal(ocost(90, o, { first: true }).total, 50 + 50);       // offer $50 + 30min @100
  assert.equal(ocost(90, o, { first: false }).total, 225 + 50);     // Premium hour 225 + 30min @100
  assert.equal(ocost(90, o, { first: false }).firstHourCharge, 225);
});

test('override lines sum to the total (rounded cents)', () => {
  const r = ocost(80, { firstHourPrice: 10.1, laterHourRate: 99.99, reason: 'x' });
  const sum = r.firstHourCharge + r.billedTiers.reduce((s, t) => s + t.cost, 0);
  assert.equal(Math.round(sum * 100) / 100, r.total);
});

test('clearing the override (null/absent) restores the normal price', () => {
  assert.equal(ocost(90, null, { first: false }).total, 337.5);
  assert.equal(ocost(90, { firstHourPrice: null, laterHourRate: null }, { first: false }).total, 337.5);
  assert.equal(ocost(90, null, { first: false }).override.applied, false);
});

test('computeRequestPricing reads pricing_override from service_requests', async () => {
  const q = async (sql) => {
    if (/FROM service_requests WHERE id/.test(sql) && /business_id/.test(sql)) {
      assert.match(sql, /pricing_override/);
      return { rows: [{ business_id: 'b1', client_id: 'c1', pricing_override: OWNER }] };
    }
    if (/FROM businesses/.test(sql)) return { rows: [{ base_hourly_rate: '150.00', category_name: 'Standard' }] };
    if (/COUNT\(\*\)/.test(sql)) return { rows: [{ count: '2' }] };
    if (/system_settings/.test(sql)) return { rows: [{ setting_value: OFFER }] };
    if (/service_hour_rate_tiers/.test(sql)) return { rows: TIERS };
    if (/service_request_time_entries/.test(sql)) return { rows: [{ start_time: SAT_6PM_PST, end_time: new Date(SAT_6PM_PST.getTime() + 90 * MIN) }] };
    throw new Error(`unexpected sql: ${sql}`);
  };
  const out = await computeRequestPricing(q, 'sr1', { deps: { initTimezone: async () => {} } });
  assert.equal(out.isFirst, false);
  assert.equal(out.result.total, 75);
  assert.equal(out.override.reason, 'site said first hour free');
});

test('validatePricingOverrideInput: strict amounts, required reason, clear', () => {
  const ok = validatePricingOverrideInput({ firstHourPrice: 0, laterHourRate: 150, reason: '  waived\u0007 by owner ' });
  assert.deepEqual(ok, { ok: true, value: { firstHourPrice: 0, laterHourRate: 150, reason: 'waived by owner' } });
  assert.deepEqual(validatePricingOverrideInput({ firstHourPrice: null, laterHourRate: 10, reason: 'abc' }).value.firstHourPrice, null);
  assert.deepEqual(validatePricingOverrideInput({ clear: true }), { ok: true, clear: true });
  const bad = [
    null, [], 'x', { clear: true, reason: 'abc' },
    { laterHourRate: 10 }, { laterHourRate: 10, reason: 'ab' }, { laterHourRate: 10, reason: 'x'.repeat(501) },
    { laterHourRate: 10, reason: 5 }, { reason: 'abcd' }, { firstHourPrice: null, laterHourRate: null, reason: 'abcd' },
    { firstHourPrice: -1, reason: 'abcd' }, { firstHourPrice: 10001, reason: 'abcd' }, { laterHourRate: 1.005, reason: 'abcd' },
    { laterHourRate: '150', reason: 'abcd' }, { laterHourRate: NaN, reason: 'abcd' }, { laterHourRate: 5, reason: 'abcd', extra: 1 }
  ];
  for (const b of bad) assert.equal(validatePricingOverrideInput(b).ok, false, JSON.stringify(b));
  assert.equal(validatePricingOverrideInput({ laterHourRate: 10000, reason: 'abc' }).ok, true);
});

test('normalizeStoredOverride: null when empty/invalid', () => {
  assert.equal(normalizeStoredOverride(null), null);
  assert.equal(normalizeStoredOverride({ firstHourPrice: null, laterHourRate: null }), null);
  assert.equal(normalizeStoredOverride({ firstHourPrice: 0 }).firstHourPrice, 0);
});

// ------------------- estimate honors the per-request override -------------------
const est = (override, { first = true } = {}) => computeCostEstimate({
  startUtc: SAT_6PM_PST, durationMinutes: 120, tiers: TIERS, baseRate: 150,
  categoryName: 'Standard', isFirstEngagement: first, offer: OFFER, override
});

test('estimate: no override -> offer pricing, override.applied=false', () => {
  const e = est(undefined);
  assert.equal(e.total, 200);
  assert.deepEqual(e.override, { applied: false, firstHourPrice: null, laterHourRate: null });
});

test('estimate: override first hour 0 + later rate 150 -> 150', () => {
  const e = est({ firstHourPrice: 0, laterHourRate: 150, reason: 'goodwill' });
  assert.equal(e.total, 150);
  assert.equal(e.firstHourCharge, 0);
  assert.deepEqual(e.override, { applied: true, firstHourPrice: 0, laterHourRate: 150 });
  assert.equal('reason' in e.override, false);
});

test('estimate: override only later rate 100 -> $50 offer + 1h x 100 = 150', () => {
  assert.equal(est({ firstHourPrice: null, laterHourRate: 100, reason: 'x' }).total, 150);
});

test('estimate: override only first hour 0 -> 0 + 1h at base 150 = 150', () => {
  assert.equal(est({ firstHourPrice: 0, laterHourRate: null, reason: 'x' }).total, 150);
});

test('estimate: override on a NON-first engagement', () => {
  const e = est({ firstHourPrice: 20, laterHourRate: 100, reason: 'x' }, { first: false });
  assert.equal(e.total, 120);
  assert.equal(e.override.applied, true);
});

test('estimate: 1-hour minimum still applies under an override', () => {
  const e = computeCostEstimate({
    startUtc: SAT_6PM_PST, durationMinutes: 30, tiers: TIERS, baseRate: 150,
    categoryName: 'Standard', isFirstEngagement: false, offer: OFFER,
    override: { firstHourPrice: 40, laterHourRate: null, reason: 'x' }
  });
  assert.equal(e.total, 40);
  assert.equal(e.billableMinutes, 60);
});

test('estimate: invalid override is ignored', () => {
  const e = est({ firstHourPrice: -5, laterHourRate: 'abc' });
  assert.equal(e.total, 200);
  assert.equal(e.override.applied, false);
});

test('toAdminOverride: admin view without internal ids; null when inactive', () => {
  const stored = { firstHourPrice: 0, laterHourRate: null, reason: 'goodwill', setByEmployeeId: 'e1', setByName: 'Pat', setAt: '2026-12-05T00:00:00Z' };
  assert.deepEqual(toAdminOverride(stored), { firstHourPrice: 0, laterHourRate: null, reason: 'goodwill', setByName: 'Pat', setAt: '2026-12-05T00:00:00Z' });
  assert.deepEqual(toAdminOverride(JSON.stringify(stored)).setByName, 'Pat');
  assert.equal(toAdminOverride(null), null);
  assert.equal(toAdminOverride({ firstHourPrice: null, laterHourRate: null }), null);
  assert.equal(toAdminOverride('not json'), null);
});

test('a manual time entry spanning a Pacific tier boundary is priced exactly like a recorded one', async () => {
  const start = z('2026-02-08T05:00:00Z'); // Sat 21:00 PST -> Premium until 22:00, then Emergency
  const end = new Date(start.getTime() + 120 * MIN);
  const run = (extra) => computeRequestPricing(async (sql) => {
    if (/FROM service_requests WHERE id/.test(sql) && /business_id/.test(sql)) return { rows: [{ business_id: 'b1', client_id: 'c1' }] };
    if (/FROM businesses/.test(sql)) return { rows: [{ base_hourly_rate: '150.00', category_name: 'Standard' }] };
    if (/COUNT\(\*\)/.test(sql)) return { rows: [{ count: '1' }] }; // not a first engagement
    if (/system_settings/.test(sql)) return { rows: [{ setting_value: OFFER }] };
    if (/service_hour_rate_tiers/.test(sql)) return { rows: TIERS };
    if (/service_request_time_entries/.test(sql)) return { rows: [{ start_time: start, end_time: end, ...extra }] };
    throw new Error(`unexpected sql: ${sql}`);
  }, 'sr1', { deps: { initTimezone: async () => {} } });
  const recorded = await run({});
  const manual = await run({ is_manual: true, manual_reason: 'forgot to stop', duration_minutes: 120 });
  assert.deepEqual(manual.result, recorded.result);
  assert.deepEqual(recorded.result.actualTierMinutes, { Premium: 60, Emergency: 60 });
  assert.equal(recorded.result.total, 525); // 60min*150*1.5 + 60min*150*2
});

test('getTimeEntries maps is_manual to isManual (additive; pricing ignores it)', async () => {
  const { getTimeEntries } = await import('./engagementPricing.js');
  const a = new Date('2026-02-08T02:00:00Z');
  const b = new Date('2026-02-08T03:00:00Z');
  let sqlSeen = '';
  const q = async (sql) => { sqlSeen = sql; return { rows: [{ start_time: a, end_time: b, is_manual: true }, { start_time: a, end_time: b, is_manual: null }] }; };
  const out = await getTimeEntries(q, 'sr1');
  assert.match(sqlSeen, /is_manual/);
  assert.deepEqual(out.map(e => e.isManual), [true, false]);
  assert.equal(out[0].start.getTime(), a.getTime());
});

// ------------------------ referral reward override ---------------------

const REWARD = { id: 'rw1' };
const rewardDeps = (reward = REWARD) => ({ initTimezone: async () => {}, getAvailableReferralReward: async () => reward });
const refQ = ({ count = '2', pricing_override = null, offer = OFFER, base = '150.00' } = {}) => async (sql) => {
  if (/FROM service_requests WHERE id/.test(sql) && /business_id/.test(sql)) return { rows: [{ business_id: 'b1', client_id: 'c1', pricing_override }] };
  if (/FROM businesses/.test(sql)) return { rows: [{ base_hourly_rate: base, category_name: 'Standard' }] };
  if (/COUNT\(\*\)/.test(sql)) return { rows: [{ count }] };
  if (/system_settings/.test(sql)) return { rows: [{ setting_value: offer }] };
  if (/service_hour_rate_tiers/.test(sql)) return { rows: TIERS };
  if (/service_request_time_entries/.test(sql)) return { rows: [{ start_time: SAT_6PM_PST, end_time: new Date(SAT_6PM_PST.getTime() + 90 * MIN) }] };
  throw new Error(`unexpected sql: ${sql}`);
};

test('referral reward applies on a non-first engagement with no staff override; math equals the override path', async () => {
  const out = await computeRequestPricing(refQ(), 'sr1', { deps: rewardDeps() });
  assert.deepEqual(out.referralReward, { id: 'rw1' });
  assert.equal(out.override.source, 'referral');
  assert.equal(out.override.rewardId, 'rw1');
  const viaOverride = ocost(90, { firstHourPrice: 50, laterHourRate: null, reason: 'Referral reward' }, { first: false });
  assert.equal(out.result.total, viaOverride.total);
  assert.equal(out.result.override.applied, true);
});

test('referral reward is NOT used on a first engagement (offer already applies)', async () => {
  const out = await computeRequestPricing(refQ({ count: '0' }), 'sr1', { deps: rewardDeps() });
  assert.equal(out.referralReward, null);
  assert.equal(out.override, null);
  assert.equal(out.result.total, 125);
});

test('staff override always wins over the referral reward', async () => {
  const out = await computeRequestPricing(refQ({ pricing_override: OWNER }), 'sr1', { deps: rewardDeps() });
  assert.equal(out.referralReward, null);
  assert.equal(out.override.reason, 'site said first hour free');
});

test('referral reward is not applied when the offer is disabled or zero priced', async () => {
  for (const offer of [{ ...OFFER, enabled: false }, { ...OFFER, firstHourPrice: 0 }]) {
    const out = await computeRequestPricing(refQ({ offer }), 'sr1', { deps: rewardDeps() });
    assert.equal(out.referralReward, null);
    assert.equal(out.override, null);
  }
});

test('skipReferral flag and a missing reward both leave the normal price', async () => {
  const skipped = await computeRequestPricing(refQ(), 'sr1', { deps: { ...rewardDeps(), skipReferral: true } });
  assert.equal(skipped.referralReward, null);
  const none = await computeRequestPricing(refQ(), 'sr1', { deps: rewardDeps(null) });
  assert.equal(none.referralReward, null);
  assert.equal(none.result.total, ocost(90, null, { first: false }).total);
});

test('getReferralOverrideForClient follows the same rules and degrades to null on lookup errors', async () => {
  const deps = rewardDeps();
  const ov = await getReferralOverrideForClient(null, 'c1', { isFirst: false, offer: OFFER, hasStaffOverride: false, deps });
  assert.equal(ov.source, 'referral');
  assert.equal(ov.firstHourPrice, 50);
  assert.equal(await getReferralOverrideForClient(null, 'c1', { isFirst: true, offer: OFFER, hasStaffOverride: false, deps }), null);
  assert.equal(await getReferralOverrideForClient(null, 'c1', { isFirst: false, offer: OFFER, hasStaffOverride: true, deps }), null);
  const boom = { getAvailableReferralReward: async () => { throw new Error('db down'); } };
  const errSpy = mock.method(console, 'error', () => {});
  try {
    assert.equal(await getReferralOverrideForClient(null, 'c1', { isFirst: false, offer: OFFER, hasStaffOverride: false, deps: boom }), null);
  } finally { errSpy.mock.restore(); }
});

// A reward must never RAISE a bill: a low-rate category whose regular first hour is already
// cheaper than the offer price must not get the $50 override (Sat 6pm PST = Premium 1.5x).
test('referral reward is NOT applied when the regular first hour is already cheaper than the offer price', async () => {
  const out = await computeRequestPricing(refQ({ base: '30.00' }), 'sr1', { deps: rewardDeps() });
  assert.equal(out.referralReward, null);
  assert.equal(out.override, null);
  const plain = await computeRequestPricing(refQ({ base: '30.00' }), 'sr1', { deps: rewardDeps(null) });
  assert.equal(out.result.total, plain.result.total);
});

test('referral reward IS applied when it is strictly cheaper (regular first hour above the offer price)', async () => {
  const out = await computeRequestPricing(refQ({ base: '150.00' }), 'sr1', { deps: rewardDeps() });
  const plain = await computeRequestPricing(refQ({ base: '150.00' }), 'sr1', { deps: rewardDeps(null) });
  assert.deepEqual(out.referralReward, { id: 'rw1' });
  assert.ok(out.result.total < plain.result.total);
});

test('applyReferralToEstimate / referralSaves follow the never-raise rule (read-only estimate path)', () => {
  const ov = { firstHourPrice: 50, laterHourRate: null, reason: 'Referral reward', source: 'referral', rewardId: 'rw1' };
  const params = (base) => ({ startUtc: SAT_6PM_PST, durationMinutes: 60, tiers: TIERS, baseRate: base, categoryName: 'Standard', isFirstEngagement: false, offer: OFFER });
  const hi = applyReferralToEstimate(params(150), ov);
  assert.equal(hi.referralRewardApplied, true);
  assert.ok(hi.estimate.total < applyReferralToEstimate(params(150), null).estimate.total);
  const lo = applyReferralToEstimate(params(30), ov);
  assert.equal(lo.referralRewardApplied, false);
  assert.equal(lo.estimate.total, applyReferralToEstimate(params(30), null).estimate.total);
  assert.equal(applyReferralToEstimate(params(150), null).referralRewardApplied, false);
  assert.equal(referralSaves({ total: 100 }, { total: 100 }), false);
  assert.equal(referralSaves({ total: 100 }, { total: 99.99 }), true);
});

// ---- default (non-injected) referral lookup: program disabled == untouched pricing; invoice -> user mapping ----

const REFERRAL_ON = { enabled: true, holdDays: 14, rewardExpiryDays: 365, maxAvailableRewardsPerReferrer: 3, maxLifetimeRewardsPerReferrer: null };
const wrapReferralQ = (base, { referral = null, rewardRow = null } = {}) => {
  const seen = [];
  const q = async (sql, params = []) => {
    const flat = sql.replace(/\s+/g, ' ');
    if (/referral_audit|referral_rewards|referrals/.test(flat)) seen.push({ sql: flat, params });
    if (/FROM system_settings/.test(flat) && params[0] === 'referral_program') return { rows: referral ? [{ setting_value: referral }] : [] };
    if (/FROM referral_rewards w JOIN referrals r/.test(flat)) return { rows: rewardRow ? [rewardRow] : [] };
    if (/SET status = 'expired'|FROM referral_rewards WHERE status = 'consumed'/.test(flat)) return { rows: [] };
    return base(sql, params);
  };
  return { q, seen };
};
const FUTURE = '2999-01-01T00:00:00Z', PAST = '2020-01-01T00:00:00Z';
const dbReward = { id: 'rwDB', referral_id: 'rf1', status: 'available', eligible_at: PAST, expires_at: FUTURE, referral_status: 'qualified' };
const initTz = { initTimezone: async () => {} };

test('program DISABLED (default): pricing is identical to the no-referral price and no referral table is read or written', async () => {
  const base = refQ();
  for (const referral of [null, { ...REFERRAL_ON, enabled: false }, { enabled: 'yes' }]) {
    const { q, seen } = wrapReferralQ(base, { referral, rewardRow: dbReward });
    const out = await computeRequestPricing(q, 'sr1', { deps: initTz });
    const plain = await computeRequestPricing(base, 'sr1', { deps: { ...initTz, skipReferral: true } });
    assert.equal(out.referralReward, null);
    assert.equal(out.override, null);
    assert.equal(out.result.total, plain.result.total);
    assert.deepEqual(out.result, plain.result);
    assert.deepEqual(seen.filter((s) => /referral_rewards|referral_audit/.test(s.sql)), []);
  }
});

test('invoice -> user mapping: the reward looked up (and later claimed) belongs to service_requests.client_id, never another user of the business', async () => {
  const { q, seen } = wrapReferralQ(refQ(), { referral: REFERRAL_ON, rewardRow: dbReward });
  const out = await computeRequestPricing(q, 'sr1', { deps: initTz });
  assert.equal(out.clientId, 'c1');
  assert.equal(out.businessId, 'b1');
  assert.equal(out.referralReward.id, 'rwDB');
  const lookup = seen.find((s) => /FROM referral_rewards w JOIN referrals r/.test(s.sql));
  assert.deepEqual(lookup.params, ['c1']);
  assert.match(lookup.sql, /w\.referrer_user_id = \$1/);
  assert.ok(seen.every((s) => !s.params.includes('b1')), 'business id is never used to find a reward');
});
