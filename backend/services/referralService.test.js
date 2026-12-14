import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { logger } from '../utils/logger.js';
import * as svc from './referralService.js';

const {
  CODE_ALPHABET, CODE_LENGTH, generateReferralCode, normalizeReferralCode, normalizeEmailForReferral,
  normalizeSettings, getReferralSettings, validateReferralSettingsInput, saveReferralSettings,
  getOrCreateReferralCode, referralCodeExists, recordReferralAtSignup, qualifyReferralOnInvoicePaid,
  voidRewardsForInvoice, approveReferral, rejectReferral, voidReward, getAvailableReferralReward,
  claimReferralReward, attachRewardToInvoice, releaseReferralReward, getReferralSummary,
  listReferralsForAdmin, isRewardUsable
} = svc;

let warnMock;
beforeEach(() => { warnMock = mock.method(logger, 'warn', () => {}); });
afterEach(() => { mock.restoreAll(); });

// Fake queryFn: handlers are [sqlSubstring, (params, sql) => rows | {rows}]; first match wins.
// Unmatched SQL throws so a test never silently passes on an unexpected query.
function makeDb(handlers = []) {
  const calls = [];
  const queryFn = async (sql, params = []) => {
    const flat = sql.replace(/\s+/g, ' ');
    calls.push({ sql: flat, params });
    for (const [needle, fn] of handlers) {
      if (flat.includes(needle)) {
        const out = typeof fn === 'function' ? await fn(params, flat) : fn;
        return Array.isArray(out) ? { rows: out } : out;
      }
    }
    if (flat.includes('INSERT INTO referral_audit')) return { rows: [] };
    throw new Error(`unexpected SQL: ${flat.slice(0, 120)}`);
  };
  const where = (needle) => calls.filter((c) => c.sql.includes(needle));
  const audits = () => where('INSERT INTO referral_audit').map((c) => ({ event: c.params[2], actorType: c.params[3], actorId: c.params[4], details: JSON.parse(c.params[5]) }));
  return { queryFn, calls, where, audits };
}

const ENABLED = { enabled: true, holdDays: 14, rewardExpiryDays: 365, maxAvailableRewardsPerReferrer: 3, maxLifetimeRewardsPerReferrer: null };
const settingsH = (over = {}) => ['FROM system_settings', [{ setting_value: { ...ENABLED, ...over } }]];
const OFFER = { enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true };
const NOW = new Date('2026-12-06T12:00:00.000Z');

// ---------------------------------------------------------------------------
// Codes
// ---------------------------------------------------------------------------
test('generateReferralCode: length, alphabet, determinism with injected randomInt', () => {
  assert.equal(CODE_ALPHABET.length, 32);
  assert.equal(CODE_LENGTH, 8);
  for (const bad of ['0', 'O', '1', 'I']) assert.ok(!CODE_ALPHABET.includes(bad));
  let i = 0;
  const seq = (min, max) => { assert.equal(min, 0); assert.equal(max, 32); return i++ % 32; };
  assert.equal(generateReferralCode(seq), 'ABCDEFGH');
  assert.equal(generateReferralCode(() => 31), '99999999');
  const real = generateReferralCode();
  assert.match(real, /^[A-HJ-NP-Z2-9]{8}$/);
});

test('normalizeReferralCode: valid, lowercase, bad lengths, forbidden letters, injection, non-strings, unicode', () => {
  assert.equal(normalizeReferralCode('ABCD2345'), 'ABCD2345');
  assert.equal(normalizeReferralCode('  abcd2345 '), 'ABCD2345');
  assert.equal(normalizeReferralCode('ABCD234'), null);
  assert.equal(normalizeReferralCode('ABCD23456'), null);
  for (const c of ['ABCD2340', 'ABCD234O', 'ABCD2341', 'ABCD234I']) assert.equal(normalizeReferralCode(c), null);
  for (const s of ["'; DROP TABLE users;--", "ABCD234' OR '1", 'ABCD2345\n; --', '<script>']) assert.equal(normalizeReferralCode(s), null);
  for (const v of [null, undefined, 12345678, {}, [], ['ABCD2345']]) assert.equal(normalizeReferralCode(v), null);
  assert.equal(normalizeReferralCode('ÀBCD2345'), null);
  assert.equal(normalizeReferralCode('ABCD234５'), null);
});

test('normalizeEmailForReferral', () => {
  assert.equal(normalizeEmailForReferral('John.Doe+promo@Gmail.com'), 'johndoe@gmail.com');
  assert.equal(normalizeEmailForReferral('j.o.h.n@googlemail.com'), 'john@gmail.com');
  assert.equal(normalizeEmailForReferral('john.doe+x@example.com'), 'john.doe@example.com');
  for (const bad of ['', 'nope', '@x.com', 'a@', 'a@b@c.com', null, 5, '+tag@gmail.com']) assert.equal(normalizeEmailForReferral(bad), '');
});

test('getOrCreateReferralCode: returns existing, creates, retries on unique violation, null for unknown user', async () => {
  let db = makeDb([['SELECT referral_code', [{ referral_code: 'EXISTING' }]]]);
  assert.equal(await getOrCreateReferralCode(db.queryFn, 'u1'), 'EXISTING');
  assert.equal(db.where('UPDATE users').length, 0);

  db = makeDb([['SELECT referral_code', []]]);
  assert.equal(await getOrCreateReferralCode(db.queryFn, 'u1'), null);

  let n = 0;
  db = makeDb([
    ['SELECT referral_code', [{ referral_code: null }]],
    ['UPDATE users', (p) => { if (n++ < 2) { const e = new Error('dup'); e.code = '23505'; throw e; } return [{ referral_code: p[0] }]; }]
  ]);
  const code = await getOrCreateReferralCode(db.queryFn, 'u1');
  assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.equal(db.where('UPDATE users').length, 3);

  db = makeDb([['SELECT referral_code', [{ referral_code: null }]], ['UPDATE users', () => { const e = new Error('x'); e.code = '23505'; throw e; }]]);
  await assert.rejects(() => getOrCreateReferralCode(db.queryFn, 'u1'), /unique referral code/);
  assert.equal(db.where('UPDATE users').length, 8);

  db = makeDb([['SELECT referral_code', [{ referral_code: null }]], ['UPDATE users', () => { const e = new Error('boom'); e.code = '42P01'; throw e; }]]);
  await assert.rejects(() => getOrCreateReferralCode(db.queryFn, 'u1'), /boom/);
});

test('referralCodeExists: invalid format never queries', async () => {
  const db = makeDb([['FROM users WHERE referral_code', [{ id: 'u1' }]]]);
  assert.equal(await referralCodeExists(db.queryFn, "'; DROP"), false);
  assert.equal(await referralCodeExists(db.queryFn, 12), false);
  assert.equal(db.calls.length, 0);
  assert.equal(await referralCodeExists(db.queryFn, 'abcd2345'), true);
  assert.deepEqual(db.calls[0].params, ['ABCD2345']);
  const none = makeDb([['FROM users WHERE referral_code', []]]);
  assert.equal(await referralCodeExists(none.queryFn, 'ABCD2345'), false);
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
test('validateReferralSettingsInput: valid, every bound, unknown/missing keys', () => {
  assert.deepEqual(validateReferralSettingsInput(ENABLED), { ok: true, settings: ENABLED });
  assert.equal(validateReferralSettingsInput({ ...ENABLED, maxLifetimeRewardsPerReferrer: 10000 }).ok, true);
  const bad = [
    { holdDays: -1 }, { holdDays: 91 }, { holdDays: 1.5 }, { holdDays: '14' },
    { rewardExpiryDays: 0 }, { rewardExpiryDays: 1826 },
    { maxAvailableRewardsPerReferrer: 0 }, { maxAvailableRewardsPerReferrer: 101 },
    { maxLifetimeRewardsPerReferrer: 0 }, { maxLifetimeRewardsPerReferrer: 10001 }, { maxLifetimeRewardsPerReferrer: undefined },
    { enabled: 'true' }, { enabled: 1 }, { extra: 1 }
  ];
  for (const b of bad) assert.equal(validateReferralSettingsInput({ ...ENABLED, ...b }).ok, false, JSON.stringify(b));
  for (const edge of [{ holdDays: 0 }, { holdDays: 90 }, { rewardExpiryDays: 1 }, { rewardExpiryDays: 1825 },
    { maxAvailableRewardsPerReferrer: 1 }, { maxAvailableRewardsPerReferrer: 100 }, { maxLifetimeRewardsPerReferrer: 1 }]) {
    assert.equal(validateReferralSettingsInput({ ...ENABLED, ...edge }).ok, true, JSON.stringify(edge));
  }
  const { enabled, ...missing } = ENABLED;
  assert.ok(enabled);
  assert.match(validateReferralSettingsInput(missing).errors.join(), /missing key: enabled/);
  assert.match(validateReferralSettingsInput({ ...ENABLED, evil: 1 }).errors.join(), /unexpected key: evil/);
  for (const v of [null, [], 'x', 5]) assert.equal(validateReferralSettingsInput(v).ok, false);
});

test('getReferralSettings: stored valid, JSON string, missing/invalid => disabled + warn', async () => {
  assert.deepEqual(await getReferralSettings(makeDb([settingsH()]).queryFn), ENABLED);
  assert.deepEqual(await getReferralSettings(makeDb([['FROM system_settings', [{ setting_value: JSON.stringify(ENABLED) }]]]).queryFn), ENABLED);
  assert.equal(normalizeSettings(JSON.stringify(ENABLED)).ok, true);
  const missing = await getReferralSettings(makeDb([['FROM system_settings', []]]).queryFn);
  assert.equal(missing.enabled, false);
  const invalid = await getReferralSettings(makeDb([settingsH({ holdDays: 999 })]).queryFn);
  assert.equal(invalid.enabled, false);
  const junk = await getReferralSettings(makeDb([['FROM system_settings', [{ setting_value: 'not json' }]]]).queryFn);
  assert.equal(junk.enabled, false);
  assert.equal(warnMock.mock.callCount(), 3);
});

test('saveReferralSettings: validates first, upserts parameterized jsonb', async () => {
  const db = makeDb([['INSERT INTO system_settings', (p) => [{ setting_value: JSON.parse(p[1]) }]]]);
  const bad = await saveReferralSettings(db.queryFn, { ...ENABLED, holdDays: 500 });
  assert.equal(bad.ok, false);
  assert.equal(db.calls.length, 0);
  const ok = await saveReferralSettings(db.queryFn, ENABLED);
  assert.equal(ok.ok, true);
  assert.deepEqual(db.calls[0].params, ['referral_program', JSON.stringify(ENABLED)]);
  assert.match(db.calls[0].sql, /ON CONFLICT \(setting_key\)/);
});

// ---------------------------------------------------------------------------
// Signup
// ---------------------------------------------------------------------------
const referrerRow = { id: 'ref1', email: 'Boss.Man@gmail.com', phone: '(555) 123-4567', phone_number: null, business_id: 'bizR' };
const signupArgs = { referredUserId: 'new1', referredBusinessId: 'bizN', rawCode: 'abcd2345', email: 'x@y.com', phone: '555-999-0000', ipHash: 'h1' };
const signupHandlers = (over = {}) => [
  settingsH(over.settings),
  ['FROM users WHERE referral_code', over.referrer === undefined ? [referrerRow] : over.referrer],
  ['FROM referrals WHERE referrer_user_id', over.ipRows ?? []],
  ['FROM referrals x WHERE x.referrer_user_id', over.notOlder ?? []],
  ['INSERT INTO referrals', over.insert ?? [{ id: 'rf1' }]]
];

test('recordReferralAtSignup: ignores disabled program, bad/unknown code, self referral', async () => {
  let r = await recordReferralAtSignup(makeDb(signupHandlers({ settings: { enabled: false } })).queryFn, signupArgs);
  assert.deepEqual(r, { recorded: false, reason: 'program_disabled', flags: [] });
  const db = makeDb(signupHandlers());
  r = await recordReferralAtSignup(db.queryFn, { ...signupArgs, rawCode: "'; DROP TABLE users" });
  assert.equal(r.reason, 'invalid_code');
  assert.equal(db.where('FROM users').length, 0);
  r = await recordReferralAtSignup(makeDb(signupHandlers({ referrer: [] })).queryFn, signupArgs);
  assert.equal(r.reason, 'unknown_code');
  r = await recordReferralAtSignup(makeDb(signupHandlers()).queryFn, { ...signupArgs, referredUserId: 'ref1' });
  assert.equal(r.reason, 'self_referral');
});

test('recordReferralAtSignup: records pending row, audit, no flags', async () => {
  const db = makeDb(signupHandlers());
  const r = await recordReferralAtSignup(db.queryFn, signupArgs);
  assert.deepEqual(r, { recorded: true, referralId: 'rf1', flags: [] });
  const ins = db.where('INSERT INTO referrals')[0];
  assert.match(ins.sql, /'pending'/);
  assert.match(ins.sql, /ON CONFLICT \(referred_user_id\) DO NOTHING/);
  assert.deepEqual(ins.params.slice(0, 6), ['ref1', 'new1', 'bizN', 'ABCD2345', 'h1', 'x@y.com']);
  assert.deepEqual(db.audits().map((a) => a.event), ['referral_recorded']);
});

test('recordReferralAtSignup: flags same email norm, phone digits, business, ip; conflict is not an error', async () => {
  const db = makeDb(signupHandlers({ ipRows: [{ '?column?': 1 }] }));
  const r = await recordReferralAtSignup(db.queryFn, {
    ...signupArgs, referredBusinessId: 'bizR', email: 'bossman+ref@googlemail.com', phone: '555.123.4567'
  });
  assert.deepEqual(r.flags, ['same_email', 'same_phone', 'same_business', 'same_ip_24h']);
  assert.deepEqual(JSON.parse(db.where('INSERT INTO referrals')[0].params[6]), r.flags);
  const dup = await recordReferralAtSignup(makeDb(signupHandlers({ insert: [] })).queryFn, signupArgs);
  assert.deepEqual(dup, { recorded: false, reason: 'already_referred', flags: [] });
});

test('recordReferralAtSignup: never throws (db failure => reason error)', async () => {
  const r = await recordReferralAtSignup(async () => { throw new Error('db down'); }, signupArgs);
  assert.deepEqual(r, { recorded: false, reason: 'error', flags: [] });
  await assert.doesNotReject(() => recordReferralAtSignup(makeDb(signupHandlers()).queryFn, { ...signupArgs, rawCode: null, email: null }));
});

// ---------------------------------------------------------------------------
// Qualification
// ---------------------------------------------------------------------------
const invoiceRow = (o = {}) => ({
  id: 'inv1', business_id: 'bizN', subtotal: '60.00', payment_status: 'paid',
  stripe_payment_intent_id: 'pi_1', stripe_payment_method_id: 'pm_new', actual_hours_breakdown: {}, ...o
});
const referralRow = (o = {}) => ({ id: 'rf1', referrer_user_id: 'ref1', status: 'pending', review_flags: [], ...o });
function qualHandlers(o = {}) {
  return [
    settingsH(o.settings),
    ['FROM invoices WHERE id = $1', o.invoice === null ? [] : [invoiceRow(o.invoice)]],
    ['FROM referrals WHERE referred_business_id', o.referral === null ? [] : [referralRow(o.referral)]],
    ["payment_status = 'paid' AND id <>", o.otherPaid ? [{ '?column?': 1 }] : []],
    ['WHERE u.id = $1 AND COALESCE(u.is_active', o.referrerActive === false ? [] : [{ '?column?': 1 }]],
    ['SELECT DISTINCT i.stripe_payment_method_id', o.referrerPms ?? []],
    ['count(*)::int AS n FROM referral_rewards WHERE referrer_user_id = $1 AND status IN', [{ n: o.availCount ?? 0 }]],
    ["status <> 'void'", [{ n: o.lifeCount ?? 0 }]],
    ['INSERT INTO referral_rewards', o.rewardInsert ?? [{ id: 'rw1' }]],
    ['UPDATE referrals SET status', []]
  ];
}
const deps = (over = {}) => ({ getFirstEngagementOffer: async () => OFFER, now: NOW, ...over });

test('qualify: offer branch grants one pending reward with hold and expiry dates', async () => {
  const db = makeDb(qualHandlers());
  const r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
  assert.equal(r.granted, true);
  assert.equal(r.rewardId, 'rw1');
  const ins = db.where('INSERT INTO referral_rewards')[0];
  assert.match(ins.sql, /ON CONFLICT \(referral_id\) DO NOTHING/);
  assert.equal(ins.params[2], '2026-12-20T12:00:00.000Z');
  assert.equal(ins.params[3], '2027-12-06T12:00:00.000Z');
  const upd = db.where("SET status = 'qualified'")[0];
  assert.deepEqual([upd.params[2], upd.params[3], upd.params[4]], ['inv1', 'pi_1', 'offer']);
  const ev = db.audits().find((a) => a.event === 'reward_granted');
  assert.equal(ev.details.qualified_via, 'offer');
});

test('qualify: hold/expiry follow settings', async () => {
  const db = makeDb(qualHandlers({ settings: { holdDays: 0, rewardExpiryDays: 30 } }));
  await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
  const ins = db.where('INSERT INTO referral_rewards')[0];
  assert.equal(ins.params[2], NOW.toISOString());
  assert.equal(ins.params[3], '2027-01-05T12:00:00.000Z');
});

test('qualify: override branch below offer price qualifies and is audited as override', async () => {
  const db = makeDb(qualHandlers({ invoice: { subtotal: '10.00', actual_hours_breakdown: JSON.stringify({ override: { applied: true } }) } }));
  const r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
  assert.equal(r.granted, true);
  assert.equal(db.audits().find((a) => a.event === 'reward_granted').details.qualified_via, 'override');
  assert.equal(db.where("SET status = 'qualified'")[0].params[4], 'override');
});

test('qualify: no reward for below minimum, $0 (even with override), not first, unpaid, disabled, no referral', async () => {
  const cases = [
    [{ invoice: { subtotal: '10.00' } }, 'below_minimum'],
    [{ invoice: { subtotal: '0.00', actual_hours_breakdown: { override: { applied: true } } } }, 'subtotal_not_positive'],
    [{ otherPaid: true }, 'not_first_invoice'],
    [{ invoice: { payment_status: 'due' } }, 'invoice_not_paid'],
    [{ settings: { enabled: false } }, 'program_disabled'],
    [{ referral: null }, 'no_referral'],
    [{ invoice: null }, 'invoice_not_found'],
    [{ referral: { status: 'rejected' } }, 'referral_not_pending']
  ];
  for (const [o, reason] of cases) {
    const db = makeDb(qualHandlers(o));
    const r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
    assert.equal(r.granted, false, reason);
    assert.equal(r.reason, reason);
    assert.equal(db.where('INSERT INTO referral_rewards').length, 0, reason);
  }
});

test('qualify: replays grant nothing (already qualified, or insert conflict)', async () => {
  let r = await qualifyReferralOnInvoicePaid(makeDb(qualHandlers({ referral: { status: 'qualified' } })).queryFn, 'inv1', deps());
  assert.deepEqual(r, { granted: false, reason: 'already_granted' });
  const db = makeDb(qualHandlers({ rewardInsert: [] }));
  r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
  assert.deepEqual(r, { granted: false, reason: 'already_granted' });
  assert.ok(!db.audits().some((a) => a.event === 'reward_granted'));
});

test('qualify: caps record qualified with no reward and an audit row', async () => {
  let db = makeDb(qualHandlers({ availCount: 3 }));
  let r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
  assert.deepEqual(r, { granted: false, reason: 'cap_reached' });
  assert.equal(db.where('INSERT INTO referral_rewards').length, 0);
  assert.equal(db.where("SET status = 'qualified'").length, 1);
  assert.equal(db.audits()[0].event, 'qualified_no_reward');
  assert.equal(db.audits()[0].details.cap, 'available_cap');

  db = makeDb(qualHandlers({ settings: { maxLifetimeRewardsPerReferrer: 2 }, lifeCount: 2 }));
  r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
  assert.equal(r.reason, 'cap_reached');
  assert.equal(db.audits()[0].details.cap, 'lifetime_cap');

  db = makeDb(qualHandlers({ settings: { maxLifetimeRewardsPerReferrer: 2 }, lifeCount: 1 }));
  assert.equal((await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps())).granted, true);
});

test('qualify: stored review flags or card fingerprint match => needs_review, no reward', async () => {
  let db = makeDb(qualHandlers({ referral: { review_flags: ['same_email'] } }));
  let r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
  assert.deepEqual(r, { granted: false, reason: 'needs_review', flags: ['same_email'] });
  assert.equal(db.where('INSERT INTO referral_rewards').length, 0);
  assert.equal(db.where("SET status = 'needs_review'").length, 1);
  assert.equal(db.audits()[0].event, 'needs_review');

  const getPaymentMethod = async (id) => ({ card: { fingerprint: id === 'pm_old' || id === 'pm_new' ? 'FP1' : 'other' } });
  db = makeDb(qualHandlers({ referrerPms: [{ pm: 'pm_old' }] }));
  r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps({ getPaymentMethod }));
  assert.deepEqual(r.flags, ['card_fingerprint_match']);
  assert.equal(r.reason, 'needs_review');
});

test('qualify: different fingerprints grant; no referrer cards => no Stripe call', async () => {
  const getPaymentMethod = mock.fn(async (id) => ({ card: { fingerprint: id } }));
  let db = makeDb(qualHandlers({ referrerPms: [{ pm: 'pm_old' }] }));
  assert.equal((await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps({ getPaymentMethod }))).granted, true);
  getPaymentMethod.mock.resetCalls();
  db = makeDb(qualHandlers());
  assert.equal((await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps({ getPaymentMethod }))).granted, true);
  assert.equal(getPaymentMethod.mock.callCount(), 0);
});

test('qualify: card check failure (throw, missing dep, missing pm id) => needs_review', async () => {
  const failing = async () => { throw new Error('stripe down'); };
  for (const [d, inv] of [
    [deps({ getPaymentMethod: failing }), {}],
    [deps(), {}],
    [deps({ getPaymentMethod: async () => ({ card: { fingerprint: 'x' } }) }), { stripe_payment_method_id: null }],
    [deps({ getPaymentMethod: async () => ({ card: {} }) }), {}]
  ]) {
    const db = makeDb(qualHandlers({ referrerPms: [{ pm: 'pm_old' }], invoice: inv }));
    const r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', d);
    assert.deepEqual([r.granted, r.reason, r.flags], [false, 'needs_review', ['card_check_failed']]);
    assert.equal(db.where('INSERT INTO referral_rewards').length, 0);
  }
  assert.ok(warnMock.mock.callCount() >= 1);
});

test('qualify (manual mark-paid): no card, referrer has paid cards => GRANTS (no card_check_failed), audited to the staff actor', async () => {
  const db = makeDb(qualHandlers({ referrerPms: [{ pm: 'pm_old' }], invoice: { stripe_payment_method_id: null } }));
  const r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps({ manual: true, actorId: 'emp-1' }));
  assert.equal(r.granted, true);
  const granted = db.audits().find((a) => a.event === 'reward_granted');
  assert.equal(granted.actorType, 'employee');
  assert.equal(granted.actorId, 'emp-1');
  assert.equal(granted.details.trigger, 'manual_mark_paid');
});

test('qualify (manual mark-paid): stored fraud flags still send it to review; card payments unchanged', async () => {
  let db = makeDb(qualHandlers({ referral: { review_flags: ['same_email'] }, invoice: { stripe_payment_method_id: null } }));
  let r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps({ manual: true, actorId: 'emp-1' }));
  assert.deepEqual([r.granted, r.reason], [false, 'needs_review']);
  assert.equal(db.where('INSERT INTO referral_rewards').length, 0);
  // non-manual with the same shape (no pm id, referrer has cards) still goes to review
  db = makeDb(qualHandlers({ referrerPms: [{ pm: 'pm_old' }], invoice: { stripe_payment_method_id: null } }));
  r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps({ getPaymentMethod: async () => ({ card: { fingerprint: 'x' } }) }));
  assert.deepEqual([r.granted, r.reason, r.flags], [false, 'needs_review', ['card_check_failed']]);
  // a non-manual grant is still attributed to the system and carries no trigger
  db = makeDb(qualHandlers());
  assert.equal((await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps())).granted, true);
  const sys = db.audits().find((a) => a.event === 'reward_granted');
  assert.equal(sys.actorType, 'system');
  assert.equal(sys.details.trigger, undefined);
});

// ---------------------------------------------------------------------------
// Void / clawback
// ---------------------------------------------------------------------------
const voidHandlers = (referral, reward) => [
  ['FROM referrals WHERE qualifying_invoice_id', referral ? [referral] : []],
  ['FROM referral_rewards WHERE referral_id', reward ? [reward] : []],
  ['UPDATE referral_rewards SET status = \'void\'', [{ id: reward?.id }]],
  ['UPDATE referrals SET status = $2', []]
];

test('voidRewardsForInvoice: pending reward voided, referral reversed, audited', async () => {
  const db = makeDb(voidHandlers({ id: 'rf1', status: 'qualified' }, { id: 'rw1', status: 'pending' }));
  const r = await voidRewardsForInvoice(db.queryFn, { invoiceId: 'inv1', reason: 'charge.refunded', event: 'reward_voided_refund' });
  assert.deepEqual(r, { voided: true, reason: 'reversed', rewardId: 'rw1' });
  assert.deepEqual(db.where("SET status = 'void'")[0].params, ['rw1', 'charge.refunded']);
  assert.deepEqual(db.where('UPDATE referrals SET status = $2')[0].params, ['rf1', 'reversed']);
  assert.equal(db.audits()[0].event, 'reward_voided_refund');
});

test('voidRewardsForInvoice: consumed reward is left alone, referral needs_review, clawback audit; idempotent', async () => {
  let db = makeDb(voidHandlers({ id: 'rf1', status: 'qualified' }, { id: 'rw1', status: 'consumed' }));
  let r = await voidRewardsForInvoice(db.queryFn, { invoiceId: 'inv1', reason: 'dispute' });
  assert.equal(r.reason, 'clawback_review');
  assert.equal(db.where("SET status = 'void'").length, 0);
  assert.deepEqual(db.where('UPDATE referrals SET status = $2')[0].params, ['rf1', 'needs_review']);
  assert.equal(db.audits()[0].event, 'clawback_review');

  db = makeDb(voidHandlers({ id: 'rf1', status: 'needs_review' }, { id: 'rw1', status: 'consumed' }));
  r = await voidRewardsForInvoice(db.queryFn, { invoiceId: 'inv1', reason: 'dispute' });
  assert.equal(r.reason, 'already_in_review');
  assert.equal(db.audits().length, 0);

  db = makeDb(voidHandlers({ id: 'rf1', status: 'reversed' }, { id: 'rw1', status: 'void' }));
  assert.equal((await voidRewardsForInvoice(db.queryFn, { invoiceId: 'inv1', reason: 'r' })).reason, 'already_closed');
  assert.equal(db.audits().length, 0);
  assert.equal((await voidRewardsForInvoice(makeDb(voidHandlers(null, null)).queryFn, { invoiceId: 'x', reason: 'r' })).reason, 'no_referral');
});

test('voidRewardsForInvoice: needs_review referral with no reward is reversed', async () => {
  const db = makeDb(voidHandlers({ id: 'rf1', status: 'needs_review' }, null));
  const r = await voidRewardsForInvoice(db.queryFn, { invoiceId: 'inv1', reason: 'refund' });
  assert.deepEqual(r, { voided: false, reason: 'reversed', rewardId: null });
  assert.equal(db.where('UPDATE referrals SET status = $2').length, 1);
});

// ---------------------------------------------------------------------------
// Availability / claim / release
// ---------------------------------------------------------------------------
const rewardRow = (o = {}) => ({
  id: 'rw1', referral_id: 'rf1', status: 'pending', referral_status: 'qualified',
  eligible_at: '2026-11-01T00:00:00Z', expires_at: '2027-11-01T00:00:00Z', ...o
});
const availHandlers = (row, settings) => [
  settingsH(settings),
  ["SET status = 'expired'", []],
  ['FROM referral_rewards w JOIN referrals r', row ? [row] : []]
];

test('isRewardUsable + getAvailableReferralReward: usable, hold not elapsed, expired, reversed, disabled', async () => {
  const get = (row, settings) => getAvailableReferralReward(makeDb(availHandlers(row, settings)).queryFn, 'ref1', { now: NOW });
  assert.equal((await get(rewardRow())).id, 'rw1');
  assert.equal(await get(rewardRow({ eligible_at: '2026-12-20T00:00:00Z' })), null);
  assert.equal(await get(rewardRow({ expires_at: '2026-12-01T00:00:00Z' })), null);
  assert.equal(await get(rewardRow({ referral_status: 'reversed' })), null);
  assert.equal(await get(rewardRow({ status: 'consumed' })), null);
  assert.equal(await get(null), null);
  const disabled = makeDb(availHandlers(rewardRow(), { enabled: false }));
  assert.equal(await getAvailableReferralReward(disabled.queryFn, 'ref1', { now: NOW }), null);
  assert.equal(disabled.calls.length, 1);
  assert.equal(isRewardUsable(null), false);
});

test('getAvailableReferralReward: lazily expires stale rewards with audit; SQL filters and orders', async () => {
  const db = makeDb([
    settingsH(),
    ["SET status = 'expired'", [{ id: 'rwOld', referral_id: 'rfOld' }]],
    ['FROM referral_rewards w JOIN referrals r', [rewardRow()]]
  ]);
  await getAvailableReferralReward(db.queryFn, 'ref1', { now: NOW });
  assert.deepEqual(db.audits().map((a) => a.event), ['reward_expired']);
  const sel = db.where('FROM referral_rewards w JOIN referrals r')[0].sql;
  assert.match(sel, /w\.eligible_at <= now\(\) AND w\.expires_at > now\(\) AND r\.status <> 'reversed'/);
  assert.match(sel, /ORDER BY w\.expires_at ASC/);
});

test('claimReferralReward: atomic guard, false on 0 rows, audit on success', async () => {
  let db = makeDb([["SET status = 'consumed'", []]]);
  assert.equal(await claimReferralReward(db.queryFn, 'rw1', { serviceRequestId: 'sr1' }), false);
  assert.equal(db.audits().length, 0);
  db = makeDb([["SET status = 'consumed'", [{ id: 'rw1', referral_id: 'rf1' }]]]);
  assert.equal(await claimReferralReward(db.queryFn, 'rw1', { serviceRequestId: 'sr1' }), true);
  const c = db.calls[0];
  assert.match(c.sql, /WHERE id = \$1 AND status IN \('pending','available'\) AND eligible_at <= now\(\) AND expires_at > now\(\)/);
  assert.deepEqual(c.params, ['rw1', 'sr1']);
  assert.equal(db.audits()[0].event, 'reward_claimed');
});

test('attachRewardToInvoice and releaseReferralReward', async () => {
  let db = makeDb([['SET consumed_invoice_id = $2', [{ id: 'rw1', referral_id: 'rf1' }]]]);
  assert.equal(await attachRewardToInvoice(db.queryFn, 'rw1', 'inv9'), true);
  assert.equal(db.audits()[0].event, 'reward_consumed');
  assert.equal(await attachRewardToInvoice(makeDb([['SET consumed_invoice_id = $2', []]]).queryFn, 'rw1', 'inv9'), false);

  db = makeDb([["SET status = 'available'", [{ id: 'rw1', referral_id: 'rf1' }]]]);
  assert.equal(await releaseReferralReward(db.queryFn, 'rw1'), true);
  assert.match(db.calls[0].sql, /consumed_at = NULL, consumed_invoice_id = NULL, consumed_service_request_id = NULL/);
  assert.match(db.calls[0].sql, /status = 'consumed'/);
  assert.equal(db.audits()[0].event, 'reward_released');
  assert.equal(await releaseReferralReward(makeDb([["SET status = 'available'", []]]).queryFn, 'rw1'), false);
});

// ---------------------------------------------------------------------------
// Read models (privacy)
// ---------------------------------------------------------------------------
test('getReferralSummary: counts, initials only, no email/phone/name leakage', async () => {
  const db = makeDb([
    ['SELECT referral_code', [{ referral_code: 'ABCD2345' }]],
    ['FROM referrals r JOIN users u', [
      { status: 'qualified', first_name: 'jane', last_name: 'Secretname', email: 'jane@leak.com', phone: '555-0000' },
      { status: 'pending', first_name: 'Bob', email: 'bob@leak.com' },
      { status: 'pending', first_name: null }
    ]],
    ['FROM referral_rewards WHERE referrer_user_id', [
      { status: 'pending', eligible_at: 'e1', expires_at: 'x1' },
      { status: 'consumed', eligible_at: 'e2', expires_at: 'x2' }
    ]]
  ]);
  const s = await getReferralSummary(db.queryFn, 'ref1');
  assert.equal(s.code, 'ABCD2345');
  assert.deepEqual(s.stats, { signedUp: 3, paid: 1, rewardsAvailable: 1, rewardsUsed: 1 });
  assert.deepEqual(s.referred, [{ initial: 'J', status: 'qualified' }, { initial: 'B', status: 'pending' }, { initial: '?', status: 'pending' }]);
  const json = JSON.stringify(s);
  for (const leak of ['leak.com', '555', 'Secretname', 'jane', '@']) assert.ok(!json.includes(leak), leak);
  assert.ok(!/email|phone|business/i.test(JSON.stringify(Object.keys(s.referred[0]))));
});

test('listReferralsForAdmin: parameterized, clamps paging', async () => {
  const db = makeDb([['FROM referrals r', [{ id: 'rf1', referrer_name: 'A B', review_flags: [] }]]]);
  const rows = await listReferralsForAdmin(db.queryFn, { status: "needs_review'; DROP", limit: 99999, offset: -5 });
  assert.equal(rows.length, 1);
  assert.deepEqual(db.calls[0].params, ["needs_review'; DROP", 200, 0]);
  assert.ok(!db.calls[0].sql.includes('DROP'));
  await listReferralsForAdmin(db.queryFn);
  assert.deepEqual(db.calls[1].params, [null, 50, 0]);
  assert.match(db.calls[0].sql, /review_flags[\s\S]*qualified_via[\s\S]*reward_status/);
});

// ---------------------------------------------------------------------------
// Admin actions
// ---------------------------------------------------------------------------
const reviewRow = (o = {}) => ({ id: 'rf1', referrer_user_id: 'ref1', status: 'needs_review', qualified_via: 'override',
  qualifying_invoice_id: 'inv1', qualifying_payment_intent_id: 'pi_1', ...o });
const approveHandlers = (row, o = {}) => [
  settingsH(o.settings),
  ['FROM referrals r WHERE r.id = $1', row ? [row] : []],
  ['count(*)::int AS n FROM referral_rewards WHERE referrer_user_id = $1 AND status IN', [{ n: o.availCount ?? 0 }]],
  ['INSERT INTO referral_rewards', [{ id: 'rw9' }]],
  ['UPDATE referrals SET status', []]
];

test('approveReferral: grants via the shared logic, audited as employee; guards', async () => {
  const db = makeDb(approveHandlers(reviewRow()));
  const r = await approveReferral(db.queryFn, 'rf1', { actorId: 'emp1', now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.granted, true);
  assert.equal(db.where('INSERT INTO referral_rewards')[0].params[2], '2026-12-20T12:00:00.000Z');
  assert.deepEqual(db.audits().map((a) => [a.event, a.actorType]), [['review_approved', 'employee'], ['reward_granted', 'employee']]);
  assert.equal(db.where("SET status = 'qualified'")[0].params[4], 'override');

  assert.equal((await approveReferral(makeDb(approveHandlers(null)).queryFn, 'x', { actorId: 'e' })).reason, 'not_found');
  assert.equal((await approveReferral(makeDb(approveHandlers(reviewRow({ status: 'qualified' }))).queryFn, 'x', { actorId: 'e' })).reason, 'not_in_review');
  assert.equal((await approveReferral(makeDb(approveHandlers(reviewRow({ qualifying_invoice_id: null }))).queryFn, 'x', { actorId: 'e' })).reason, 'no_qualifying_invoice');
  const capped = await approveReferral(makeDb(approveHandlers(reviewRow(), { availCount: 3 })).queryFn, 'rf1', { actorId: 'e', now: NOW });
  assert.equal(capped.reason, 'cap_reached');
});

test('approveReferral: grant=false qualifies without a reward', async () => {
  const db = makeDb(approveHandlers(reviewRow()));
  const r = await approveReferral(db.queryFn, 'rf1', { actorId: 'emp1', grant: false, now: NOW });
  assert.deepEqual(r, { ok: true, granted: false, reason: 'approved_no_reward' });
  assert.equal(db.where('INSERT INTO referral_rewards').length, 0);
  assert.equal(db.audits()[0].event, 'review_approved_no_reward');
});

test('rejectReferral / voidReward: reason 3..500 required, state guards, audited', async () => {
  const rejDb = (rows) => makeDb([["SET status = 'rejected'", rows]]);
  for (const bad of [undefined, null, 5, '', 'ab', '  a ', 'x'.repeat(501)]) {
    const db = rejDb([{ id: 'rf1' }]);
    assert.deepEqual(await rejectReferral(db.queryFn, 'rf1', { actorId: 'e', reason: bad }), { ok: false, reason: 'invalid_reason' });
    assert.equal(db.calls.length, 0);
  }
  let db = rejDb([{ id: 'rf1' }]);
  assert.deepEqual(await rejectReferral(db.queryFn, 'rf1', { actorId: 'e1', reason: '  same card  ' }), { ok: true });
  assert.deepEqual(db.calls[0].params, ['rf1', 'same card']);
  assert.deepEqual([db.audits()[0].event, db.audits()[0].actorType], ['review_rejected', 'employee']);
  assert.equal((await rejectReferral(rejDb([]).queryFn, 'rf1', { actorId: 'e', reason: 'fraud' })).reason, 'not_rejectable');

  const vdb = (rows) => makeDb([["SET status = 'void'", rows], ['UPDATE referrals SET status = $2', []]]);
  for (const bad of [undefined, 'no', 'y'.repeat(501), {}]) {
    assert.equal((await voidReward(vdb([{ id: 'rw1', referral_id: 'rf1' }]).queryFn, 'rw1', { actorId: 'e', reason: bad })).reason, 'invalid_reason');
  }
  db = vdb([{ id: 'rw1', referral_id: 'rf1' }]);
  assert.deepEqual(await voidReward(db.queryFn, 'rw1', { actorId: 'e1', reason: 'abuse confirmed' }), { ok: true, rewardId: 'rw1' });
  assert.deepEqual(db.where('UPDATE referrals SET status = $2')[0].params, ['rf1', 'reversed']);
  assert.equal(db.audits()[0].event, 'reward_voided_by_staff');
  assert.equal((await voidReward(vdb([]).queryFn, 'rw1', { actorId: 'e', reason: 'abuse confirmed' })).reason, 'not_voidable');
});

// ---------------------------------------------------------------------------
// Phase 1.1 hardening
// ---------------------------------------------------------------------------
const ovr = (subtotal) => ({ subtotal, actual_hours_breakdown: JSON.stringify({ override: { applied: true } }) });

test('qualify: override floor is strictly greater than $1.00 (constant, not a setting)', async () => {
  assert.equal(svc.OVERRIDE_QUALIFY_FLOOR, 1);
  for (const sub of ['0.01', '1.00']) {
    const db = makeDb(qualHandlers({ invoice: ovr(sub) }));
    const r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
    assert.deepEqual([r.granted, r.reason], [false, 'below_override_floor'], sub);
    assert.equal(db.where('INSERT INTO referral_rewards').length, 0, sub);
  }
  const db = makeDb(qualHandlers({ invoice: ovr('1.01') }));
  assert.equal((await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps())).granted, true);
  assert.equal(db.audits().find((a) => a.event === 'reward_granted').details.qualified_via, 'override');
});

test('qualify: non-override invoice below the live offer price still gets below_minimum (floor does not apply)', async () => {
  const r = await qualifyReferralOnInvoicePaid(makeDb(qualHandlers({ invoice: { subtotal: '5.00' } })).queryFn, 'inv1', deps());
  assert.equal(r.reason, 'below_minimum');
});

test('qualify: inactive/deleted referrer (or their business) => needs_review with flag, no reward, audited', async () => {
  const db = makeDb(qualHandlers({ referrerActive: false }));
  const r = await qualifyReferralOnInvoicePaid(db.queryFn, 'inv1', deps());
  assert.deepEqual([r.granted, r.reason, r.flags], [false, 'needs_review', ['referrer_inactive']]);
  assert.equal(db.where('INSERT INTO referral_rewards').length, 0);
  assert.deepEqual(db.audits().map((a) => a.event), ['needs_review']);
  const q = db.where('WHERE u.id = $1 AND COALESCE(u.is_active')[0].sql;
  assert.match(q, /soft_delete/);
  assert.match(q, /b\.soft_delete/);
});

test('signup: code lookup excludes inactive/soft-deleted referrers and their businesses (treated as unknown)', async () => {
  const db = makeDb(signupHandlers());
  await recordReferralAtSignup(db.queryFn, signupArgs);
  const sql = db.where('FROM users WHERE referral_code')[0].sql;
  assert.match(sql, /COALESCE\(is_active, true\)/);
  assert.match(sql, /NOT COALESCE\(soft_delete, false\)/);
  assert.match(sql, /businesses b WHERE b\.id = users\.business_id/);
  const r = await recordReferralAtSignup(makeDb(signupHandlers({ referrer: [] })).queryFn, signupArgs);
  assert.deepEqual(r, { recorded: false, reason: 'unknown_code', flags: [] });
});

test('signup: referrer newer than the referred user, or a referral cycle, is flagged (never silently granted)', async () => {
  const db = makeDb(signupHandlers({ notOlder: [{ '?column?': 1 }] }));
  const r = await recordReferralAtSignup(db.queryFn, signupArgs);
  assert.deepEqual(r.flags, ['referrer_not_older']);
  assert.deepEqual(db.where('FROM referrals x WHERE x.referrer_user_id')[0].params, ['ref1', 'new1']);
  const sql = db.where('FROM referrals x WHERE x.referrer_user_id')[0].sql;
  assert.match(sql, /r\.created_at > d\.created_at/);
});

test('signup: same user as referrer is rejected before any insert (self referral)', async () => {
  const db = makeDb(signupHandlers());
  const r = await recordReferralAtSignup(db.queryFn, { ...signupArgs, referredUserId: 'ref1' });
  assert.equal(r.reason, 'self_referral');
  assert.equal(db.where('INSERT INTO referrals').length, 0);
});
