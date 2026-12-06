/**
 * referralService - the ONE authoritative implementation of the client referral program
 * (plan: docs/PRPs/referral-program.md; schema: migrations/089_referral_program.sql).
 *
 * Pure helpers + async functions taking an injected `queryFn(sql, params)`. Never imports routes,
 * express or a pool. Stripe access is injected (`deps.getPaymentMethod`). Parameterized SQL only.
 * Every state change writes a referral_audit row (append-only).
 *
 * Companion callers (other lanes): routes/client/referrals.js, routes/admin/referrals.js,
 * routes/emailVerification.js (signup), routes/client/payments.js (webhook),
 * services/engagementPricing.js + routes/admin/serviceRequests/lifecycle.js (applying the reward).
 */
import crypto from 'node:crypto';
import { logger } from '../utils/logger.js';

export const REFERRAL_PROGRAM_KEY = 'referral_program';
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;

const CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
const DAY_MS = 86400000;
const MAX_CODE_ATTEMPTS = 8;
const REASON_MIN = 3;
const REASON_MAX = 500;
const DISABLED_SETTINGS = Object.freeze({
  enabled: false, holdDays: 14, rewardExpiryDays: 365,
  maxAvailableRewardsPerReferrer: 3, maxLifetimeRewardsPerReferrer: null
});
const SETTING_KEYS = Object.keys(DISABLED_SETTINGS);

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isIntInRange = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const parseJson = (v) => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return null; }
};
const resolveNow = (now) => {
  const v = typeof now === 'function' ? now() : now;
  return v instanceof Date && !Number.isNaN(v.getTime()) ? v : new Date();
};
const digitsOnly = (s) => String(s ?? '').replace(/\D/g, '');

// ---------------------------------------------------------------------------
// Codes and normalization (pure)
// ---------------------------------------------------------------------------

export function generateReferralCode(randomIntFn = crypto.randomInt) {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[randomIntFn(0, CODE_ALPHABET.length)];
  return out;
}

export function normalizeReferralCode(input) {
  if (typeof input !== 'string') return null;
  const code = input.trim().toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

export function normalizeEmailForReferral(email) {
  if (typeof email !== 'string') return '';
  const s = email.trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at < 1 || at === s.length - 1 || s.indexOf('@') !== at) return '';
  let local = s.slice(0, at).split('+')[0];
  let domain = s.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return local ? `${local}@${domain}` : '';
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Strict validator shared by the admin PUT and the stored-value reader. */
export function validateReferralSettingsInput(input) {
  if (!isPlainObject(input)) return { ok: false, errors: ['value must be an object'] };
  const errors = [];
  for (const k of Object.keys(input)) if (!SETTING_KEYS.includes(k)) errors.push(`unexpected key: ${k}`);
  for (const k of SETTING_KEYS) if (!(k in input)) errors.push(`missing key: ${k}`);
  if ('enabled' in input && typeof input.enabled !== 'boolean') errors.push('enabled must be a boolean');
  if ('holdDays' in input && !isIntInRange(input.holdDays, 0, 90)) errors.push('holdDays must be an integer 0..90');
  if ('rewardExpiryDays' in input && !isIntInRange(input.rewardExpiryDays, 1, 1825)) {
    errors.push('rewardExpiryDays must be an integer 1..1825');
  }
  if ('maxAvailableRewardsPerReferrer' in input && !isIntInRange(input.maxAvailableRewardsPerReferrer, 1, 100)) {
    errors.push('maxAvailableRewardsPerReferrer must be an integer 1..100');
  }
  const life = input.maxLifetimeRewardsPerReferrer;
  if ('maxLifetimeRewardsPerReferrer' in input && life !== null && !isIntInRange(life, 1, 10000)) {
    errors.push('maxLifetimeRewardsPerReferrer must be null or an integer 1..10000');
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, settings: Object.fromEntries(SETTING_KEYS.map((k) => [k, input[k]])) };
}

/** Stored-value normalizer: {ok, settings} | {ok:false, errors} (same rules as the admin input). */
export function normalizeSettings(raw) {
  return validateReferralSettingsInput(parseJson(raw));
}

export async function getReferralSettings(queryFn) {
  const res = await queryFn('SELECT setting_value FROM system_settings WHERE setting_key = $1', [REFERRAL_PROGRAM_KEY]);
  if (!res.rows || res.rows.length === 0) {
    logger.warn(`[referralService] system_settings.${REFERRAL_PROGRAM_KEY} is missing; referral program disabled`);
    return { ...DISABLED_SETTINGS };
  }
  const n = normalizeSettings(res.rows[0].setting_value);
  if (!n.ok) {
    logger.warn(`[referralService] invalid ${REFERRAL_PROGRAM_KEY} setting (${n.errors.join('; ')}); referral program disabled`);
    return { ...DISABLED_SETTINGS };
  }
  return n.settings;
}

export async function saveReferralSettings(queryFn, input) {
  const v = validateReferralSettingsInput(input);
  if (!v.ok) return v;
  const res = await queryFn(`
    INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
    VALUES ($1, $2::jsonb, 'referral', 'Client referral program settings.')
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
    RETURNING setting_key, setting_value, setting_type, description, updated_at
  `, [REFERRAL_PROGRAM_KEY, JSON.stringify(v.settings)]);
  return { ok: true, value: res.rows[0].setting_value, row: res.rows[0] };
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export async function writeAudit(queryFn, { referralId = null, rewardId = null, event, actorType = 'system', actorId = null, details = {} }) {
  await queryFn(
    `INSERT INTO referral_audit (referral_id, reward_id, event, actor_type, actor_id, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [referralId, rewardId, event, actorType, actorId, JSON.stringify(details ?? {})]
  );
}

// ---------------------------------------------------------------------------
// Code ownership
// ---------------------------------------------------------------------------

export async function getOrCreateReferralCode(queryFn, userId) {
  const cur = await queryFn('SELECT referral_code FROM users WHERE id = $1', [userId]);
  if (!cur.rows || cur.rows.length === 0) return null;
  if (cur.rows[0].referral_code) return cur.rows[0].referral_code;
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    try {
      const upd = await queryFn(
        'UPDATE users SET referral_code = $1 WHERE id = $2 AND referral_code IS NULL RETURNING referral_code',
        [generateReferralCode(), userId]
      );
      if (upd.rows && upd.rows.length) return upd.rows[0].referral_code;
      const again = await queryFn('SELECT referral_code FROM users WHERE id = $1', [userId]);
      if (again.rows?.[0]?.referral_code) return again.rows[0].referral_code;
    } catch (err) {
      if (err?.code !== '23505') throw err;
    }
  }
  throw new Error('could not allocate a unique referral code');
}

async function findReferrerByCode(queryFn, rawCode) {
  const code = normalizeReferralCode(rawCode);
  if (!code) return null;
  const res = await queryFn(
    'SELECT id, email, phone, phone_number, business_id FROM users WHERE referral_code = $1 LIMIT 1',
    [code]
  );
  return res.rows?.[0] ? { ...res.rows[0], code } : null;
}

export async function referralCodeExists(queryFn, rawCode) {
  return (await findReferrerByCode(queryFn, rawCode)) !== null;
}

// ---------------------------------------------------------------------------
// Signup
// ---------------------------------------------------------------------------

async function collectSignupFlags(queryFn, referrer, { referredBusinessId, email, phone, ipHash }) {
  const flags = [];
  const emailNorm = normalizeEmailForReferral(email);
  if (emailNorm && emailNorm === normalizeEmailForReferral(referrer.email)) flags.push('same_email');
  const phoneDigits = digitsOnly(phone);
  const referrerPhones = [digitsOnly(referrer.phone), digitsOnly(referrer.phone_number)];
  if (phoneDigits.length >= 7 && referrerPhones.includes(phoneDigits)) flags.push('same_phone');
  if (referredBusinessId && referredBusinessId === referrer.business_id) flags.push('same_business');
  if (ipHash) {
    const r = await queryFn(
      `SELECT 1 FROM referrals WHERE referrer_user_id = $1 AND signup_ip_hash = $2
         AND created_at > now() - interval '24 hours' LIMIT 1`,
      [referrer.id, ipHash]
    );
    if (r.rows?.length) flags.push('same_ip_24h');
  }
  return flags;
}

async function insertReferral(queryFn, referrer, p, flags) {
  const res = await queryFn(
    `INSERT INTO referrals (referrer_user_id, referred_user_id, referred_business_id, code_used,
                            status, signup_ip_hash, signup_email_norm, review_flags)
     VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7::jsonb)
     ON CONFLICT (referred_user_id) DO NOTHING
     RETURNING id`,
    [referrer.id, p.referredUserId, p.referredBusinessId ?? null, referrer.code, p.ipHash ?? null,
      normalizeEmailForReferral(p.email) || null, JSON.stringify(flags)]
  );
  return res.rows?.[0]?.id ?? null;
}

/** Never throws for a bad code; a bad/unknown code simply records nothing. */
export async function recordReferralAtSignup(queryFn, p) {
  const none = (reason) => ({ recorded: false, reason, flags: [] });
  try {
    if (!(await getReferralSettings(queryFn)).enabled) return none('program_disabled');
    if (normalizeReferralCode(p.rawCode) === null) return none('invalid_code');
    const referrer = await findReferrerByCode(queryFn, p.rawCode);
    if (!referrer) return none('unknown_code');
    if (referrer.id === p.referredUserId) return none('self_referral');
    const flags = await collectSignupFlags(queryFn, referrer, p);
    const referralId = await insertReferral(queryFn, referrer, p, flags);
    if (!referralId) return none('already_referred');
    await writeAudit(queryFn, { referralId, event: 'referral_recorded', details: { flags } });
    return { recorded: true, referralId, flags };
  } catch (err) {
    logger.warn(`[referralService] recordReferralAtSignup failed: ${err.message}`);
    return none('error');
  }
}

// ---------------------------------------------------------------------------
// Qualification (reward grant)
// ---------------------------------------------------------------------------

const qualifyingVia = (invoice, offer) => {
  const subtotal = Number(invoice.subtotal);
  if (!(subtotal > 0)) return { reason: 'subtotal_not_positive' };
  if (subtotal >= offer.firstHourPrice) return { via: 'offer' };
  const bd = parseJson(invoice.actual_hours_breakdown);
  if (bd?.override?.applied === true) return { via: 'override' };
  return { reason: 'below_minimum' };
};

async function cardFlags(queryFn, referral, invoice, deps) {
  // A manually recorded payment (cash/check/etc.) has no card to fingerprint; the other fraud flags still apply.
  if (deps.manual) return [];
  const rows = await queryFn(
    `SELECT DISTINCT i.stripe_payment_method_id AS pm FROM invoices i
       JOIN users u ON u.business_id = i.business_id
      WHERE u.id = $1 AND i.payment_status = 'paid' AND i.stripe_payment_method_id IS NOT NULL LIMIT 20`,
    [referral.referrer_user_id]
  );
  const referrerPms = (rows.rows || []).map((r) => r.pm);
  if (referrerPms.length === 0) return [];
  if (typeof deps.getPaymentMethod !== 'function' || !invoice.stripe_payment_method_id) return ['card_check_failed'];
  try {
    const referredFp = (await deps.getPaymentMethod(invoice.stripe_payment_method_id))?.card?.fingerprint;
    for (const pm of referrerPms) {
      const fp = (await deps.getPaymentMethod(pm))?.card?.fingerprint;
      if (fp && referredFp && fp === referredFp) return ['card_fingerprint_match'];
    }
    return referredFp ? [] : ['card_check_failed'];
  } catch (err) {
    logger.warn(`[referralService] card fingerprint check failed: ${err.message}`);
    return ['card_check_failed'];
  }
}

async function markQualified(queryFn, referralId, invoice, via, nowIso) {
  await queryFn(
    `UPDATE referrals SET status = 'qualified', qualified_at = $2::timestamptz, qualifying_invoice_id = $3,
            qualifying_payment_intent_id = $4, qualified_via = $5
      WHERE id = $1 AND status IN ('pending','needs_review','qualified')`,
    [referralId, nowIso, invoice.id, invoice.stripe_payment_intent_id ?? null, via]
  );
}

async function capReached(queryFn, referrerId, settings) {
  const avail = await queryFn(
    `SELECT count(*)::int AS n FROM referral_rewards WHERE referrer_user_id = $1 AND status IN ('pending','available')`,
    [referrerId]
  );
  if ((avail.rows?.[0]?.n ?? 0) >= settings.maxAvailableRewardsPerReferrer) return 'available_cap';
  if (settings.maxLifetimeRewardsPerReferrer === null) return null;
  const life = await queryFn(
    `SELECT count(*)::int AS n FROM referral_rewards WHERE referrer_user_id = $1 AND status <> 'void'`,
    [referrerId]
  );
  return (life.rows?.[0]?.n ?? 0) >= settings.maxLifetimeRewardsPerReferrer ? 'lifetime_cap' : null;
}

/** Shared by auto-qualification and staff approval: cap check, idempotent reward insert, referral update. */
async function grantReward(queryFn, referral, invoice, { via, settings, now, actorType, actorId, trigger }) {
  const nowDate = resolveNow(now);
  const nowIso = nowDate.toISOString();
  const actor = { actorType, actorId };
  const capReason = await capReached(queryFn, referral.referrer_user_id, settings);
  if (capReason) {
    await markQualified(queryFn, referral.id, invoice, via, nowIso);
    await writeAudit(queryFn, { referralId: referral.id, event: 'qualified_no_reward', ...actor, details: { cap: capReason, qualified_via: via } });
    return { granted: false, reason: 'cap_reached' };
  }
  const eligibleAt = new Date(nowDate.getTime() + settings.holdDays * DAY_MS).toISOString();
  const expiresAt = new Date(nowDate.getTime() + settings.rewardExpiryDays * DAY_MS).toISOString();
  const ins = await queryFn(
    `INSERT INTO referral_rewards (referral_id, referrer_user_id, status, eligible_at, expires_at)
     VALUES ($1, $2, 'pending', $3::timestamptz, $4::timestamptz)
     ON CONFLICT (referral_id) DO NOTHING RETURNING id`,
    [referral.id, referral.referrer_user_id, eligibleAt, expiresAt]
  );
  await markQualified(queryFn, referral.id, invoice, via, nowIso);
  const rewardId = ins.rows?.[0]?.id;
  if (!rewardId) return { granted: false, reason: 'already_granted' };
  await writeAudit(queryFn, { referralId: referral.id, rewardId, event: 'reward_granted', ...actor,
    details: { qualified_via: via, eligible_at: eligibleAt, expires_at: expiresAt, ...(trigger ? { trigger } : {}) } });
  return { granted: true, reason: 'granted', rewardId, eligibleAt, expiresAt };
}

async function isFirstPaidInvoice(queryFn, invoice) {
  const r = await queryFn(
    `SELECT 1 FROM invoices WHERE business_id = $1 AND payment_status = 'paid' AND id <> $2 LIMIT 1`,
    [invoice.business_id, invoice.id]
  );
  return !(r.rows?.length);
}

async function sendToReview(queryFn, referral, invoice, via, flags) {
  await queryFn(
    `UPDATE referrals SET status = 'needs_review', review_flags = $2::jsonb, qualifying_invoice_id = $3,
            qualifying_payment_intent_id = $4, qualified_via = $5
      WHERE id = $1 AND status = 'pending'`,
    [referral.id, JSON.stringify(flags), invoice.id, invoice.stripe_payment_intent_id ?? null, via]
  );
  await writeAudit(queryFn, { referralId: referral.id, event: 'needs_review', details: { flags, qualified_via: via } });
  return { granted: false, reason: 'needs_review', flags };
}

async function loadQualificationContext(queryFn, invoiceId) {
  const inv = await queryFn(
    `SELECT id, business_id, subtotal, payment_status, stripe_payment_intent_id,
            stripe_payment_method_id, actual_hours_breakdown
       FROM invoices WHERE id = $1`, [invoiceId]);
  const invoice = inv.rows?.[0];
  if (!invoice) return { reason: 'invoice_not_found' };
  if (invoice.payment_status !== 'paid') return { reason: 'invoice_not_paid' };
  const ref = await queryFn(
    `SELECT id, referrer_user_id, status, review_flags FROM referrals
      WHERE referred_business_id = $1 ORDER BY created_at ASC LIMIT 1`, [invoice.business_id]);
  const referral = ref.rows?.[0];
  if (!referral) return { reason: 'no_referral' };
  if (referral.status === 'qualified') return { reason: 'already_granted' };
  if (referral.status !== 'pending') return { reason: 'referral_not_pending' };
  return { invoice, referral };
}

export async function qualifyReferralOnInvoicePaid(queryFn, invoiceId, deps = {}) {
  const settings = await getReferralSettings(queryFn);
  if (!settings.enabled) return { granted: false, reason: 'program_disabled' };
  const ctx = await loadQualificationContext(queryFn, invoiceId);
  if (!ctx.invoice) return { granted: false, reason: ctx.reason };
  const { invoice, referral } = ctx;
  if (!(await isFirstPaidInvoice(queryFn, invoice))) return { granted: false, reason: 'not_first_invoice' };
  const getOffer = deps.getFirstEngagementOffer ?? (await import('./engagementPricing.js')).getFirstEngagementOffer;
  const offer = await getOffer(queryFn);
  const q = qualifyingVia(invoice, offer);
  if (!q.via) return { granted: false, reason: q.reason };
  const stored = parseJson(referral.review_flags);
  const flags = [...(Array.isArray(stored) ? stored : []), ...(await cardFlags(queryFn, referral, invoice, deps))];
  if (flags.length) return sendToReview(queryFn, referral, invoice, q.via, [...new Set(flags)]);
  return grantReward(queryFn, referral, invoice, {
    via: q.via, settings, now: deps.now,
    actorType: deps.manual ? 'employee' : 'system',
    actorId: deps.manual ? (deps.actorId ?? null) : null,
    trigger: deps.manual ? 'manual_mark_paid' : undefined
  });
}

// ---------------------------------------------------------------------------
// Refund / dispute / admin void
// ---------------------------------------------------------------------------

async function setReferralStatus(queryFn, referralId, status) {
  await queryFn('UPDATE referrals SET status = $2 WHERE id = $1', [referralId, status]);
}

/** Idempotent: refund/dispute on the qualifying invoice voids an unused reward or flags a consumed one. */
export async function voidRewardsForInvoice(queryFn, { invoiceId, reason, event = 'reward_voided' }) {
  const ref = await queryFn('SELECT id, status FROM referrals WHERE qualifying_invoice_id = $1 LIMIT 1', [invoiceId]);
  const referral = ref.rows?.[0];
  if (!referral) return { voided: false, reason: 'no_referral' };
  if (['reversed', 'rejected'].includes(referral.status)) return { voided: false, reason: 'already_closed' };
  const rw = await queryFn('SELECT id, status FROM referral_rewards WHERE referral_id = $1', [referral.id]);
  const reward = rw.rows?.[0];
  if (reward?.status === 'consumed') {
    if (referral.status === 'needs_review') return { voided: false, reason: 'already_in_review', rewardId: reward.id };
    await setReferralStatus(queryFn, referral.id, 'needs_review');
    await writeAudit(queryFn, { referralId: referral.id, rewardId: reward.id, event: 'clawback_review', details: { reason, invoiceId } });
    return { voided: false, reason: 'clawback_review', rewardId: reward.id };
  }
  let rewardId = null;
  if (reward && ['pending', 'available'].includes(reward.status)) {
    const upd = await queryFn(
      `UPDATE referral_rewards SET status = 'void', void_reason = $2
        WHERE id = $1 AND status IN ('pending','available') RETURNING id`, [reward.id, reason]);
    rewardId = upd.rows?.[0]?.id ?? null;
  }
  await setReferralStatus(queryFn, referral.id, 'reversed');
  await writeAudit(queryFn, { referralId: referral.id, rewardId, event, details: { reason, invoiceId } });
  return { voided: rewardId !== null, reason: 'reversed', rewardId };
}

/** Free-text reason for staff actions: trimmed string of 3..500 chars, else null. */
function cleanReason(reason) {
  if (typeof reason !== 'string') return null;
  const t = reason.trim();
  return t.length >= REASON_MIN && t.length <= REASON_MAX ? t : null;
}

export async function voidReward(queryFn, rewardId, { actorId, reason } = {}) {
  const clean = cleanReason(reason);
  if (!clean) return { ok: false, reason: 'invalid_reason' };
  const upd = await queryFn(
    `UPDATE referral_rewards SET status = 'void', void_reason = $2
      WHERE id = $1 AND status IN ('pending','available') RETURNING id, referral_id`, [rewardId, clean]);
  const row = upd.rows?.[0];
  if (!row) return { ok: false, reason: 'not_voidable' };
  await setReferralStatus(queryFn, row.referral_id, 'reversed');
  await writeAudit(queryFn, { referralId: row.referral_id, rewardId: row.id, event: 'reward_voided_by_staff',
    actorType: 'employee', actorId, details: { reason: clean } });
  return { ok: true, rewardId: row.id };
}

export async function rejectReferral(queryFn, referralId, { actorId, reason } = {}) {
  const clean = cleanReason(reason);
  if (!clean) return { ok: false, reason: 'invalid_reason' };
  const upd = await queryFn(
    `UPDATE referrals SET status = 'rejected', reject_reason = $2
      WHERE id = $1 AND status IN ('needs_review','pending') RETURNING id`, [referralId, clean]);
  if (!upd.rows?.length) return { ok: false, reason: 'not_rejectable' };
  await writeAudit(queryFn, { referralId, event: 'review_rejected', actorType: 'employee', actorId, details: { reason: clean } });
  return { ok: true };
}

export async function approveReferral(queryFn, referralId, { actorId, grant = true, now } = {}) {
  const res = await queryFn(
    `SELECT r.id, r.referrer_user_id, r.status, r.qualified_via, r.qualifying_invoice_id,
            r.qualifying_payment_intent_id FROM referrals r WHERE r.id = $1`, [referralId]);
  const referral = res.rows?.[0];
  if (!referral) return { ok: false, reason: 'not_found' };
  if (referral.status !== 'needs_review') return { ok: false, reason: 'not_in_review' };
  if (!referral.qualifying_invoice_id) return { ok: false, reason: 'no_qualifying_invoice' };
  const invoice = { id: referral.qualifying_invoice_id, stripe_payment_intent_id: referral.qualifying_payment_intent_id };
  const via = referral.qualified_via ?? 'offer';
  const actor = { actorType: 'employee', actorId };
  if (!grant) {
    await markQualified(queryFn, referral.id, invoice, via, resolveNow(now).toISOString());
    await writeAudit(queryFn, { referralId, event: 'review_approved_no_reward', ...actor, details: { qualified_via: via } });
    return { ok: true, granted: false, reason: 'approved_no_reward' };
  }
  await writeAudit(queryFn, { referralId, event: 'review_approved', ...actor, details: { qualified_via: via } });
  const settings = await getReferralSettings(queryFn);
  const out = await grantReward(queryFn, referral, invoice, { via, settings, now, ...actor });
  return { ok: true, ...out };
}

// ---------------------------------------------------------------------------
// Reward availability / claim / release (consumed by pricing + invoice close)
// ---------------------------------------------------------------------------

/** Pure: is this reward row usable at `now`? (defense in depth on top of the SQL filter) */
export function isRewardUsable(reward, now = new Date()) {
  if (!reward || !['pending', 'available'].includes(reward.status)) return false;
  if (reward.referral_status === 'reversed') return false;
  const t = now.getTime();
  return new Date(reward.eligible_at).getTime() <= t && new Date(reward.expires_at).getTime() > t;
}

async function expireStaleRewards(queryFn, userId) {
  const res = await queryFn(
    `UPDATE referral_rewards SET status = 'expired'
      WHERE referrer_user_id = $1 AND status IN ('pending','available') AND expires_at <= now()
      RETURNING id, referral_id`, [userId]);
  for (const row of res.rows || []) {
    await writeAudit(queryFn, { referralId: row.referral_id, rewardId: row.id, event: 'reward_expired' });
  }
}

export async function getAvailableReferralReward(queryFn, userId, deps = {}) {
  if (!(await getReferralSettings(queryFn)).enabled) return null;
  await expireStaleRewards(queryFn, userId);
  const res = await queryFn(
    `SELECT w.id, w.referral_id, w.status, w.eligible_at, w.expires_at, r.status AS referral_status
       FROM referral_rewards w JOIN referrals r ON r.id = w.referral_id
      WHERE w.referrer_user_id = $1 AND w.status IN ('pending','available')
        AND w.eligible_at <= now() AND w.expires_at > now() AND r.status <> 'reversed'
      ORDER BY w.expires_at ASC, w.created_at ASC LIMIT 1`, [userId]);
  const row = res.rows?.[0] ?? null;
  return isRewardUsable(row, resolveNow(deps.now)) ? row : null;
}

export async function claimReferralReward(queryFn, rewardId, { serviceRequestId } = {}) {
  const res = await queryFn(
    `UPDATE referral_rewards SET status = 'consumed', consumed_at = now(), consumed_service_request_id = $2
      WHERE id = $1 AND status IN ('pending','available') AND eligible_at <= now() AND expires_at > now()
        AND NOT EXISTS (SELECT 1 FROM referrals r WHERE r.id = referral_id AND r.status = 'reversed')
      RETURNING id, referral_id`, [rewardId, serviceRequestId ?? null]);
  const row = res.rows?.[0];
  if (!row) return false;
  await writeAudit(queryFn, { referralId: row.referral_id, rewardId: row.id, event: 'reward_claimed', details: { serviceRequestId } });
  return true;
}

export async function attachRewardToInvoice(queryFn, rewardId, invoiceId) {
  const res = await queryFn(
    `UPDATE referral_rewards SET consumed_invoice_id = $2 WHERE id = $1 AND status = 'consumed' RETURNING id, referral_id`,
    [rewardId, invoiceId]);
  const row = res.rows?.[0];
  if (!row) return false;
  await writeAudit(queryFn, { referralId: row.referral_id, rewardId: row.id, event: 'reward_consumed', details: { invoiceId } });
  return true;
}

/** Compensating action when the invoice INSERT failed after a successful claim. */
export async function releaseReferralReward(queryFn, rewardId) {
  const res = await queryFn(
    `UPDATE referral_rewards SET status = 'available', consumed_at = NULL, consumed_invoice_id = NULL,
            consumed_service_request_id = NULL
      WHERE id = $1 AND status = 'consumed' RETURNING id, referral_id`, [rewardId]);
  const row = res.rows?.[0];
  if (!row) return false;
  await writeAudit(queryFn, { referralId: row.referral_id, rewardId: row.id, event: 'reward_released' });
  return true;
}

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

const initialOf = (name) => {
  const c = String(name ?? '').trim().charAt(0);
  return c ? c.toUpperCase() : '?';
};

/** Privacy: referred people appear only as a first initial + status. */
export async function getReferralSummary(queryFn, userId) {
  const code = await getOrCreateReferralCode(queryFn, userId);
  const refs = await queryFn(
    `SELECT r.status, u.first_name FROM referrals r JOIN users u ON u.id = r.referred_user_id
      WHERE r.referrer_user_id = $1 ORDER BY r.created_at DESC`, [userId]);
  const rws = await queryFn(
    `SELECT status, eligible_at, expires_at FROM referral_rewards WHERE referrer_user_id = $1 ORDER BY created_at DESC`, [userId]);
  const referred = (refs.rows || []).map((r) => ({ initial: initialOf(r.first_name), status: r.status }));
  const rewards = (rws.rows || []).map((w) => ({ status: w.status, eligibleAt: w.eligible_at, expiresAt: w.expires_at }));
  return {
    code,
    stats: {
      signedUp: referred.length,
      paid: referred.filter((r) => r.status === 'qualified').length,
      rewardsAvailable: rewards.filter((w) => ['pending', 'available'].includes(w.status)).length,
      rewardsUsed: rewards.filter((w) => w.status === 'consumed').length
    },
    rewards,
    referred
  };
}

export async function listReferralsForAdmin(queryFn, { status, limit = 50, offset = 0 } = {}) {
  const lim = Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 50));
  const off = Math.max(0, Number.parseInt(offset, 10) || 0);
  const res = await queryFn(
    `SELECT r.id, r.status, r.review_flags, r.qualified_via, r.reject_reason, r.created_at, r.qualified_at,
            r.code_used, r.qualifying_invoice_id,
            TRIM(CONCAT(ru.first_name, ' ', ru.last_name)) AS referrer_name,
            TRIM(CONCAT(du.first_name, ' ', du.last_name)) AS referred_name,
            b.business_name AS referred_business_name,
            w.id AS reward_id, w.status AS reward_status, w.eligible_at, w.expires_at
       FROM referrals r
       JOIN users ru ON ru.id = r.referrer_user_id
       JOIN users du ON du.id = r.referred_user_id
       LEFT JOIN businesses b ON b.id = r.referred_business_id
       LEFT JOIN referral_rewards w ON w.referral_id = r.id
      WHERE ($1::text IS NULL OR r.status = $1)
      ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`,
    [status ?? null, lim, off]);
  return res.rows || [];
}
