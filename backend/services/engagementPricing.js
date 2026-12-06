/**
 * engagementPricing - the ONE authoritative implementation of engagement pricing.
 *
 * Business rules (decided by the owner):
 *  - Base hourly rate comes from the business's hourly_rate_categories row,
 *    falling back to the DEFAULT category (is_default AND is_active). Never a
 *    hard-coded number; no default category => fail loudly.
 *  - Time-slot rate = base x tier multiplier from service_hour_rate_tiers. Tier
 *    rows are PACIFIC WALL-CLOCK, so every minute is classified through
 *    timezoneService.getBusinessDayAndTime (never getUTCDay/getUTCHours).
 *    A tier row with time_end '00:00:00' means end of day (24:00:00).
 *  - Billing quantity: minimum 1 hour, rounded UP to whole 15-minute blocks.
 *    Minutes added by the minimum/rounding extend the LAST time entry's
 *    timeline and are tier-classified like any other minute.
 *  - First engagement offer (system_settings key first_engagement_offer):
 *    when enabled, the first hour costs exactly firstHourPrice and later hours
 *    are flat base rate (laterHoursAtBaseRate) or tier-weighted.
 *
 * The core (classifyMinutes / computeBillableMinutes / computeEngagementCost /
 * computeCostEstimate / normalizeOffer / validateFirstEngagementOfferInput) is
 * pure. The async helpers take an injected `queryFn(sql, params)`.
 *
 * Companion callers: routes/admin/serviceRequests/{lifecycle,queries}.js,
 * routes/client/{serviceRequests,scheduler}.js, routes/public.js,
 * routes/admin/systemSettings.js.
 */
import { timezoneService } from '../utils/timezoneUtils.js';
import { logger } from '../utils/logger.js';

export const FIRST_ENGAGEMENT_OFFER_KEY = 'first_engagement_offer';
export const MAX_FIRST_HOUR_PRICE = 10000;
const MINUTE_MS = 60000;
const FIRST_HOUR_MINUTES = 60;
const MIN_BILLABLE_MINUTES = 60;
const BLOCK_MINUTES = 15;
const DISABLED_OFFER = Object.freeze({ enabled: false, firstHourPrice: 0, laterHoursAtBaseRate: false });

const safeJson = (t) => { try { return JSON.parse(t); } catch { return null; } };
const roundCents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// ---------------------------------------------------------------------------
// Tier classification
// ---------------------------------------------------------------------------

const normTime = (t) => {
  const s = String(t ?? '');
  return s.length === 5 ? `${s}:00` : s;
};
// time_end '00:00:00' means end of day.
const normEnd = (t) => {
  const s = normTime(t);
  return s === '00:00:00' ? '24:00:00' : s;
};

function indexTiers(tiers) {
  const byDay = new Map();
  const sorted = [...(tiers || [])].sort((a, b) => (Number(b.tier_level) || 0) - (Number(a.tier_level) || 0));
  for (const t of sorted) {
    const day = Number(t.day_of_week);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push({
      tierName: t.tier_name,
      multiplier: parseFloat(t.rate_multiplier),
      start: normTime(t.time_start),
      end: normEnd(t.time_end)
    });
  }
  return byDay;
}

function tierAt(index, instant) {
  const { dayOfWeek, timeString } = timezoneService.getBusinessDayAndTime(instant);
  const rows = index.get(dayOfWeek) || [];
  for (const r of rows) {
    if (timeString >= r.start && timeString < r.end) return r;
  }
  return { tierName: 'Standard', multiplier: 1 };
}

/** Classify a contiguous run of `minutes` one-minute slots starting at startMs. */
function classifySegment(index, startMs, minutes, out) {
  for (let i = 0; i < minutes; i++) {
    const instant = new Date(startMs + i * MINUTE_MS);
    const { tierName, multiplier } = tierAt(index, instant);
    const last = out[out.length - 1];
    if (last && last.tierName === tierName && last.multiplier === multiplier) {
      last.minutes += 1;
    } else {
      out.push({ tierName, multiplier, minutes: 1, start: instant });
    }
  }
}

const sumByTier = (blocks) => {
  const m = {};
  for (const b of blocks) m[b.tierName] = (m[b.tierName] || 0) + b.minutes;
  return m;
};

const wholeMinutes = (startMs, endMs) => Math.max(0, Math.ceil((endMs - startMs) / MINUTE_MS));

/**
 * Per-minute Pacific classification of [startUtc, endUtc).
 * @returns {{minutesByTier: Object<string, number>, totalMinutes: number,
 *            blocks: Array<{tierName, multiplier, minutes, start}>}}
 */
export function classifyMinutes(startUtc, endUtc, tiers) {
  const startMs = new Date(startUtc).getTime();
  const minutes = wholeMinutes(startMs, new Date(endUtc).getTime());
  const blocks = [];
  classifySegment(indexTiers(tiers), startMs, minutes, blocks);
  return { minutesByTier: sumByTier(blocks), totalMinutes: minutes, blocks };
}

/** Minimum 1 hour, rounded UP to whole 15-minute blocks. */
export function computeBillableMinutes(actualMinutes) {
  const m = Number.isFinite(actualMinutes) && actualMinutes > 0 ? actualMinutes : 0;
  return Math.max(MIN_BILLABLE_MINUTES, Math.ceil(m / BLOCK_MINUTES) * BLOCK_MINUTES);
}

// ---------------------------------------------------------------------------
// Offer settings
// ---------------------------------------------------------------------------

/**
 * Lenient normalization used when READING the stored setting: wrong types are
 * invalid; an out-of-range price is clamped to 0..MAX and rounded to cents.
 */
export function normalizeOffer(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['offer must be an object'] };
  }
  if (typeof raw.enabled !== 'boolean') errors.push('enabled must be a boolean');
  if (typeof raw.laterHoursAtBaseRate !== 'boolean') errors.push('laterHoursAtBaseRate must be a boolean');
  if (typeof raw.firstHourPrice !== 'number' || !Number.isFinite(raw.firstHourPrice)) {
    errors.push('firstHourPrice must be a finite number');
  }
  if (errors.length) return { ok: false, errors };
  const price = roundCents(Math.min(MAX_FIRST_HOUR_PRICE, Math.max(0, raw.firstHourPrice)));
  return {
    ok: true,
    offer: { enabled: raw.enabled, firstHourPrice: price, laterHoursAtBaseRate: raw.laterHoursAtBaseRate }
  };
}

/** Strict 0..MAX, <=2 decimals check shared by the offer and the per-request override. */
function moneyAmountError(p, name) {
  if (typeof p !== 'number' || !Number.isFinite(p)) return `${name} must be a finite number`;
  if (p < 0 || p > MAX_FIRST_HOUR_PRICE) return `${name} must be between 0 and ${MAX_FIRST_HOUR_PRICE}`;
  if (Math.abs(p * 100 - Math.round(p * 100)) > 1e-6) return `${name} must have at most 2 decimal places`;
  return null;
}

export const MIN_OVERRIDE_REASON = 3;
export const MAX_OVERRIDE_REASON = 500;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * Strict validation of the per-request pricing override body (admin PUT).
 * Returns {ok, clear:true} or {ok, value:{firstHourPrice, laterHourRate, reason}}
 * where a null amount means "use the normal rule for that part".
 */
export function validatePricingOverrideInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['body must be an object'] };
  }
  if (input.clear === true) {
    const extra = Object.keys(input).filter(k => k !== 'clear');
    return extra.length ? { ok: false, errors: [`unexpected key: ${extra[0]}`] } : { ok: true, clear: true };
  }
  const errors = [];
  for (const k of Object.keys(input)) {
    if (!['firstHourPrice', 'laterHourRate', 'reason'].includes(k)) errors.push(`unexpected key: ${k}`);
  }
  const amt = (name) => {
    const v = input[name];
    if (v === undefined || v === null) return null;
    const e = moneyAmountError(v, name);
    if (e) errors.push(e);
    return v;
  };
  const firstHourPrice = amt('firstHourPrice');
  const laterHourRate = amt('laterHourRate');
  if (firstHourPrice === null && laterHourRate === null && !errors.length) {
    errors.push('set firstHourPrice and/or laterHourRate, or send clear:true');
  }
  let reason = '';
  if (typeof input.reason !== 'string') {
    errors.push('reason is required');
  } else {
    reason = input.reason.replace(CONTROL_CHARS, '').trim();
    if (reason.length < MIN_OVERRIDE_REASON || reason.length > MAX_OVERRIDE_REASON) {
      errors.push(`reason must be ${MIN_OVERRIDE_REASON}-${MAX_OVERRIDE_REASON} characters`);
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { firstHourPrice, laterHourRate, reason } };
}

/** Normalize a stored override (jsonb) to {firstHourPrice, laterHourRate, ...} or null when inactive. */
export function normalizeStoredOverride(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_FIRST_HOUR_PRICE ? roundCents(v) : null);
  const firstHourPrice = num(raw.firstHourPrice);
  const laterHourRate = num(raw.laterHourRate);
  if (firstHourPrice === null && laterHourRate === null) return null;
  return { ...raw, firstHourPrice, laterHourRate };
}

/** Admin-only view of a stored override: {firstHourPrice, laterHourRate, reason, setByName, setAt} or null. */
export function toAdminOverride(raw) {
  const ov = normalizeStoredOverride(typeof raw === 'string' ? safeJson(raw) : raw);
  if (!ov) return null;
  return {
    firstHourPrice: ov.firstHourPrice,
    laterHourRate: ov.laterHourRate,
    reason: typeof ov.reason === 'string' ? ov.reason : null,
    setByName: typeof ov.setByName === 'string' ? ov.setByName : null,
    setAt: typeof ov.setAt === 'string' ? ov.setAt : null
  };
}

/** Strict validation used when WRITING the setting (admin PUT). */
export function validateFirstEngagementOfferInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['value must be an object'] };
  }
  const errors = [];
  const allowed = ['enabled', 'firstHourPrice', 'laterHoursAtBaseRate'];
  for (const k of Object.keys(input)) {
    if (!allowed.includes(k)) errors.push(`unexpected key: ${k}`);
  }
  for (const k of allowed) {
    if (!(k in input)) errors.push(`missing key: ${k}`);
  }
  if ('enabled' in input && typeof input.enabled !== 'boolean') errors.push('enabled must be a boolean');
  if ('laterHoursAtBaseRate' in input && typeof input.laterHoursAtBaseRate !== 'boolean') {
    errors.push('laterHoursAtBaseRate must be a boolean');
  }
  if ('firstHourPrice' in input) {
    const e = moneyAmountError(input.firstHourPrice, 'firstHourPrice');
    if (e) errors.push(e);
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      enabled: input.enabled,
      firstHourPrice: input.firstHourPrice,
      laterHoursAtBaseRate: input.laterHoursAtBaseRate
    }
  };
}

/** Read the offer; missing/invalid => disabled (with a warning). DB errors propagate. */
export async function getFirstEngagementOffer(queryFn) {
  const res = await queryFn(
    'SELECT setting_value FROM system_settings WHERE setting_key = $1',
    [FIRST_ENGAGEMENT_OFFER_KEY]
  );
  if (!res.rows || res.rows.length === 0) {
    logger.warn(`[engagementPricing] system_settings.${FIRST_ENGAGEMENT_OFFER_KEY} is missing; first-engagement offer disabled`);
    return { ...DISABLED_OFFER };
  }
  let raw = res.rows[0].setting_value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = null; }
  }
  const n = normalizeOffer(raw);
  if (!n.ok) {
    logger.warn(`[engagementPricing] invalid ${FIRST_ENGAGEMENT_OFFER_KEY} setting (${n.errors.join('; ')}); first-engagement offer disabled`);
    return { ...DISABLED_OFFER };
  }
  return n.offer;
}

/** Validate then upsert the offer. Invalid input never reaches the DB. */
export async function saveFirstEngagementOffer(queryFn, input) {
  const v = validateFirstEngagementOfferInput(input);
  if (!v.ok) return v;
  const res = await queryFn(`
    INSERT INTO system_settings (setting_key, setting_value, setting_type, description, created_at, updated_at)
    VALUES ('${FIRST_ENGAGEMENT_OFFER_KEY}', $1::jsonb, 'pricing',
            'First-engagement offer: first hour price, and whether later hours bill at the flat base rate.', NOW(), NOW())
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
    RETURNING setting_key, setting_value, setting_type, description, updated_at
  `, [JSON.stringify(v.value)]);
  const row = res.rows[0];
  return { ok: true, value: row.setting_value, row };
}

// ---------------------------------------------------------------------------
// DB helpers (injected queryFn)
// ---------------------------------------------------------------------------

/** Business category rate, else the DEFAULT category; throws if neither exists. */
export async function getBaseRateForBusiness(queryFn, businessId) {
  if (businessId) {
    const own = await queryFn(`
      SELECT hrc.base_hourly_rate, hrc.category_name
      FROM businesses b
      JOIN hourly_rate_categories hrc ON hrc.id = b.rate_category_id
      WHERE b.id = $1
    `, [businessId]);
    const r = own.rows[0];
    if (r && r.base_hourly_rate !== null && r.base_hourly_rate !== undefined) {
      return { baseRate: parseFloat(r.base_hourly_rate), categoryName: r.category_name, source: 'business_category' };
    }
  }
  const def = await queryFn(`
    SELECT base_hourly_rate, category_name
    FROM hourly_rate_categories
    WHERE is_default = true AND is_active = true
    ORDER BY display_order NULLS LAST, category_name
    LIMIT 1
  `);
  const d = def.rows[0];
  if (!d || d.base_hourly_rate === null || d.base_hourly_rate === undefined) {
    const err = new Error('No default hourly rate category configured (is_default = true AND is_active = true)');
    err.code = 'NO_DEFAULT_RATE_CATEGORY';
    throw err;
  }
  return { baseRate: parseFloat(d.base_hourly_rate), categoryName: d.category_name, source: 'default_category' };
}

/**
 * The single "first non-cancelled request for this client" check.
 * @param {{serviceRequestId?: string, createdAt?: Date|string}} ref
 */
export async function isFirstEngagement(queryFn, clientId, ref = {}) {
  const base = `
    SELECT COUNT(*) as count
    FROM service_requests sr
    JOIN service_request_statuses srs ON sr.status_id = srs.id
    WHERE sr.client_id = $1
      AND sr.soft_delete = false
      AND srs.name != 'Cancelled'`;
  let res;
  if (ref.serviceRequestId) {
    res = await queryFn(`${base}
      AND sr.created_at < (SELECT created_at FROM service_requests WHERE id = $2)`,
    [clientId, ref.serviceRequestId]);
  } else if (ref.createdAt) {
    res = await queryFn(`${base}
      AND sr.created_at < $2`, [clientId, ref.createdAt]);
  } else {
    throw new Error('isFirstEngagement requires serviceRequestId or createdAt');
  }
  return parseInt(res.rows[0].count, 10) === 0;
}

/** All active rate-tier rows (every day), highest tier level first. */
export async function loadActiveTiers(queryFn) {
  const res = await queryFn(`
    SELECT tier_name, tier_level, day_of_week, time_start, time_end, rate_multiplier
    FROM service_hour_rate_tiers
    WHERE is_active = true
    ORDER BY tier_level DESC
  `);
  return res.rows;
}

/** Time entries as [{start, end}] (an open entry ends NOW), chronological. */
export async function getTimeEntries(queryFn, serviceRequestId) {
  const res = await queryFn(`
    SELECT start_time, COALESCE(end_time, NOW()) AS end_time, COALESCE(is_manual, false) AS is_manual
    FROM service_request_time_entries
    WHERE service_request_id = $1
    ORDER BY start_time
  `, [serviceRequestId]);
  return res.rows.map(r => ({ start: new Date(r.start_time), end: new Date(r.end_time), isManual: r.is_manual === true }));
}

// ---------------------------------------------------------------------------
// Cost computation (pure)
// ---------------------------------------------------------------------------

const aggregateBlocks = (blocks, baseRate) => {
  const map = new Map();
  for (const b of blocks) {
    const key = `${b.tierName}|${b.multiplier}`;
    const cur = map.get(key) || { tierName: b.tierName, multiplier: b.multiplier, minutes: 0 };
    cur.minutes += b.minutes;
    map.set(key, cur);
  }
  return [...map.values()].map(t => ({
    ...t,
    hours: t.minutes / 60,
    rate: roundCents(baseRate * t.multiplier),
    cost: roundCents((t.minutes * baseRate * t.multiplier) / 60)
  }));
};

const emptyResult = (taxRate) => ({
  actualMinutes: 0, billableMinutes: 0, actualTierMinutes: {}, tierBreakdown: {}, blocks: [],
  billedTiers: [], listTotal: 0, total: 0, taxRate: taxRate || 0, taxAmount: 0, totalWithTax: 0,
  firstHourCharge: 0, waivedMinutes: 0, isFirstServiceRequest: false, isFirstRequest: false,
  firstHourDiscount: undefined, firstHourCompBreakdown: undefined,
  firstEngagement: { applied: false, firstHourPrice: 0, laterHourRate: null, listTotal: 0, savings: 0 },
  override: { applied: false, firstHourPrice: null, laterHourRate: null, reason: null }
});

/**
 * @param {{entries: Array<{start: Date, end: Date}>, tiers: Array, baseRate: number,
 *          isFirstEngagement: boolean, offer?: object, taxRate?: number,
 *          override?: {firstHourPrice: number|null, laterHourRate: number|null}}} p
 */
export function computeEngagementCost({ entries, tiers, baseRate, isFirstEngagement: isFirst, offer, taxRate = 0, override = null }) {
  if (!Number.isFinite(baseRate)) throw new Error('computeEngagementCost requires a numeric baseRate');
  if (!entries || entries.length === 0) {
    const r = emptyResult(taxRate);
    r.isFirstServiceRequest = r.isFirstRequest = !!isFirst;
    return r;
  }
  const index = indexTiers(tiers);

  const segments = entries.map(e => {
    const startMs = new Date(e.start).getTime();
    return { startMs, minutes: wholeMinutes(startMs, new Date(e.end).getTime()) };
  });
  const actualMinutes = segments.reduce((s, x) => s + x.minutes, 0);
  const billableMinutes = computeBillableMinutes(actualMinutes);

  const actualBlocks = [];
  for (const s of segments) classifySegment(index, s.startMs, s.minutes, actualBlocks);

  // Extension continues the LAST entry's timeline.
  const last = segments[segments.length - 1];
  const extra = billableMinutes - actualMinutes;
  const extBlocks = [];
  classifySegment(index, last.startMs + last.minutes * MINUTE_MS, extra, extBlocks);

  const blocks = [];
  for (const b of [...actualBlocks, ...extBlocks]) {
    const prev = blocks[blocks.length - 1];
    if (prev && prev.tierName === b.tierName && prev.multiplier === b.multiplier) prev.minutes += b.minutes;
    else blocks.push({ ...b });
  }

  const listTiers = aggregateBlocks(blocks, baseRate);
  const tierBreakdown = {};
  for (const t of listTiers) {
    const prev = tierBreakdown[t.tierName];
    tierBreakdown[t.tierName] = prev
      ? { ...prev, minutes: prev.minutes + t.minutes, hours: (prev.minutes + t.minutes) / 60, cost: roundCents(prev.cost + t.cost) }
      : { tierName: t.tierName, multiplier: t.multiplier, minutes: t.minutes, hours: t.hours, cost: t.cost };
  }
  const listTotalRaw = blocks.reduce((s, b) => s + (b.minutes * baseRate * b.multiplier) / 60, 0);
  const listTotal = roundCents(listTotalRaw);

  const offerApplied = !!(isFirst && offer && offer.enabled);
  const ov = normalizeStoredOverride(override);
  const ovFirst = !!ov && ov.firstHourPrice !== null;
  const ovLater = !!ov && ov.laterHourRate !== null;
  // The first hour is a flat, separately-priced line whenever the offer or an override governs it.
  const applied = offerApplied || !!ov;
  let billedTiers;
  let firstHourCharge = 0;
  let firstHourBlocks = [];
  let laterHourRate = null;
  let totalRaw;

  if (applied) {
    // Split the chronological timeline at the first 60 minutes.
    let remaining = FIRST_HOUR_MINUTES;
    const later = [];
    for (const b of blocks) {
      if (remaining >= b.minutes) {
        firstHourBlocks.push({ ...b });
        remaining -= b.minutes;
      } else if (remaining > 0) {
        firstHourBlocks.push({ ...b, minutes: remaining });
        later.push({ ...b, minutes: b.minutes - remaining });
        remaining = 0;
      } else {
        later.push({ ...b });
      }
    }
    if (ovFirst) firstHourCharge = ov.firstHourPrice;
    else if (offerApplied) firstHourCharge = offer.firstHourPrice;
    else firstHourCharge = roundCents(firstHourBlocks.reduce((s, b) => s + (b.minutes * baseRate * b.multiplier) / 60, 0));

    const laterMinutes = later.reduce((s, b) => s + b.minutes, 0);
    const flatLater = (rate) => {
      laterHourRate = rate;
      // Cost is derived from the (cent-rounded) line rate so invoice lines sum exactly.
      return laterMinutes > 0
        ? [{ tierName: 'Standard', multiplier: 1, minutes: laterMinutes, hours: laterMinutes / 60, rate: roundCents(rate), cost: roundCents((laterMinutes * rate) / 60) }]
        : [];
    };
    if (ovLater) billedTiers = flatLater(ov.laterHourRate);
    else if (offerApplied && offer.laterHoursAtBaseRate) billedTiers = flatLater(baseRate);
    else billedTiers = aggregateBlocks(later, baseRate);
    totalRaw = firstHourCharge + billedTiers.reduce((s, t) => s + t.cost, 0);
  } else {
    billedTiers = listTiers;
    totalRaw = listTotalRaw;
  }

  const total = roundCents(totalRaw);
  const savings = roundCents(listTotal - total);
  const showDiscount = applied && savings > 0;
  const taxAmount = roundCents(total * (taxRate || 0));

  return {
    actualMinutes,
    billableMinutes,
    actualTierMinutes: sumByTier(actualBlocks),
    tierBreakdown,
    blocks,
    billedTiers,
    listTotal,
    total,
    taxRate: taxRate || 0,
    taxAmount,
    totalWithTax: roundCents(total + taxAmount),
    firstHourCharge,
    waivedMinutes: applied ? FIRST_HOUR_MINUTES : 0,
    isFirstServiceRequest: !!isFirst,
    isFirstRequest: !!isFirst,
    // Legacy fields (meaning preserved): discount relative to the list price.
    firstHourDiscount: showDiscount ? savings : undefined,
    firstHourCompBreakdown: showDiscount
      ? firstHourBlocks.map(b => ({
          tierName: b.tierName,
          multiplier: b.multiplier,
          hours: b.minutes / 60,
          discount: roundCents((b.minutes * baseRate * b.multiplier) / 60)
        }))
      : undefined,
    firstEngagement: {
      applied,
      firstHourPrice: applied ? firstHourCharge : 0,
      laterHourRate,
      listTotal,
      savings: applied ? Math.max(0, savings) : 0
    },
    override: {
      applied: !!ov,
      firstHourPrice: ov ? ov.firstHourPrice : null,
      laterHourRate: ov ? ov.laterHourRate : null,
      reason: ov ? ov.reason ?? null : null
    }
  };
}

/**
 * Pre-booking / per-request ESTIMATE in the legacy response shape the
 * dashboards read ({baseRate, rateCategoryName, durationHours, total, subtotal,
 * firstHourDiscount, firstHourCompBreakdown, breakdown, isFirstRequest}) plus
 * the new fields. Uses exactly the same math as invoicing.
 */
export function computeCostEstimate({ startUtc, durationMinutes, tiers, baseRate, categoryName, isFirstEngagement: isFirst, offer, taxRate, override = null }) {
  const start = new Date(startUtc);
  const r = computeEngagementCost({
    entries: [{ start, end: new Date(start.getTime() + durationMinutes * MINUTE_MS) }],
    tiers, baseRate, isFirstEngagement: isFirst, offer, taxRate, override: normalizeStoredOverride(override)
  });
  return {
    baseRate,
    rateCategoryName: categoryName,
    durationHours: durationMinutes / 60,
    total: r.total,
    subtotal: r.listTotal,
    firstHourDiscount: r.firstHourDiscount,
    firstHourCompBreakdown: r.firstHourCompBreakdown,
    breakdown: r.blocks.map(b => ({
      tierName: b.tierName,
      multiplier: b.multiplier,
      hours: b.minutes / 60,
      cost: roundCents((b.minutes * baseRate * b.multiplier) / 60)
    })),
    isFirstRequest: r.isFirstRequest,
    // New fields
    billableMinutes: r.billableMinutes,
    billableHours: r.billableMinutes / 60,
    listTotal: r.listTotal,
    firstHourCharge: r.firstHourCharge,
    firstEngagement: r.firstEngagement,
    // Flag + amounts only: the reason / who-set-it stay admin-side.
    override: { applied: r.override.applied, firstHourPrice: r.override.firstHourPrice, laterHourRate: r.override.laterHourRate }
  };
}

/** True only if the reward price is strictly lower than the regular price (rewards never raise a bill). */
export function referralSaves(regularResult, rewardResult) {
  return Number(rewardResult?.total) < Number(regularResult?.total);
}

/**
 * Read-only estimate with the referral reward applied ONLY when it lowers the price.
 * Returns {estimate, referralRewardApplied}. `params` are computeCostEstimate params.
 */
export function applyReferralToEstimate(params, referralOverride) {
  const regular = computeCostEstimate(params);
  if (!referralOverride) return { estimate: regular, referralRewardApplied: false };
  const rewarded = computeCostEstimate({ ...params, override: referralOverride });
  return referralSaves(regular, rewarded)
    ? { estimate: rewarded, referralRewardApplied: true }
    : { estimate: regular, referralRewardApplied: false };
}

/**
 * Referral-reward price override for a client, or null. Same rules everywhere:
 * never with a staff override, never on a first engagement (the offer already
 * applies), only while the offer is enabled with a positive price, and only if
 * the client has a usable reward. Read-only (does not claim the reward). Any
 * referral lookup failure degrades to "no reward" so pricing never depends on it.
 */
export async function getReferralOverrideForClient(queryFn, clientId, { isFirst, offer, hasStaffOverride, deps = {} } = {}) {
  if (hasStaffOverride || isFirst !== false || deps.skipReferral) return null;
  if (!offer?.enabled || !(offer.firstHourPrice > 0)) return null;
  try {
    const lookup = deps.getAvailableReferralReward ?? (await import('./referralService.js')).getAvailableReferralReward;
    const reward = await lookup(queryFn, clientId);
    if (!reward?.id) return null;
    return { firstHourPrice: offer.firstHourPrice, laterHourRate: null, reason: 'Referral reward', source: 'referral', rewardId: reward.id };
  } catch (err) {
    console.error('Referral reward lookup failed (ignored):', err.message);
    return null;
  }
}

/**
 * Load everything for one service request and price its actual time entries.
 * Returns null when the request does not exist. `deps.initTimezone` is
 * injectable so tests need no database.
 */
export async function computeRequestPricing(queryFn, serviceRequestId, { taxRate = 0, deps = {} } = {}) {
  const sr = await queryFn(
    'SELECT business_id, client_id, pricing_override FROM service_requests WHERE id = $1',
    [serviceRequestId]
  );
  if (sr.rows.length === 0) return null;
  const { business_id: businessId, client_id: clientId } = sr.rows[0];
  let override = normalizeStoredOverride(
    typeof sr.rows[0].pricing_override === 'string' ? safeJson(sr.rows[0].pricing_override) : sr.rows[0].pricing_override
  );

  await (deps.initTimezone ? deps.initTimezone() : timezoneService.init());

  const rate = await getBaseRateForBusiness(queryFn, businessId);
  const first = await isFirstEngagement(queryFn, clientId, { serviceRequestId });
  const offer = await getFirstEngagementOffer(queryFn);
  const tiers = await loadActiveTiers(queryFn);
  const entries = await getTimeEntries(queryFn, serviceRequestId);

  const costInput = { entries, tiers, baseRate: rate.baseRate, isFirstEngagement: first, offer, taxRate };
  let result = computeEngagementCost({ ...costInput, override });
  // A reward must NEVER raise a price: use it only if it is strictly cheaper than the
  // regular price (e.g. a low-rate category whose first hour is already under the offer price).
  let referralReward = null;
  const referralOverride = await getReferralOverrideForClient(queryFn, clientId, {
    isFirst: first, offer, hasStaffOverride: !!override, deps
  });
  if (referralOverride) {
    const withReward = computeEngagementCost({ ...costInput, override: normalizeStoredOverride(referralOverride) });
    if (referralSaves(result, withReward)) {
      override = normalizeStoredOverride(referralOverride);
      result = withReward;
      referralReward = { id: referralOverride.rewardId };
    }
  }
  return { businessId, clientId, rate, isFirst: first, offer, tiers, entries, override, result, referralReward };
}
