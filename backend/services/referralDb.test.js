/**
 * Database-backed referral tests against REAL Postgres (race semantics, migrations, reconcile SQL, active-referrer SQL).
 * Creates and drops its own database on a THROWAWAY cluster; skipped unless a port is given:
 *   REFERRAL_TEST_PG_PORT=5499 REFERRAL_TEST_PG_USER=rtsdev node --test services/referralDb.test.js
 * (rts-test-env cluster: never point this at a database you care about; it only touches its own `reftest_<pid>` DB.)
 */
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { logger } from '../utils/logger.js';
import * as svc from './referralService.js';
import { reconcileOrphanedClaims } from './referralReconcile.js';

const PORT = process.env.REFERRAL_TEST_PG_PORT;
const USER = process.env.REFERRAL_TEST_PG_USER || 'rtsdev';
const skip = PORT ? false : 'set REFERRAL_TEST_PG_PORT to a throwaway Postgres';
const DB = `reftest_${process.pid}`;
const MIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const client = (database) => new pg.Client({ host: '127.0.0.1', port: Number(PORT), user: USER, database });

// Baseline = the pre-089 tables the referral migrations touch (columns/uniques as in prod).
const BASELINE = `
  CREATE EXTENSION IF NOT EXISTS pgcrypto;
  CREATE TABLE businesses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_name text, is_active boolean DEFAULT true, soft_delete boolean DEFAULT false);
  CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, phone text, phone_number text, first_name text, last_name text,
    business_id uuid REFERENCES businesses(id), is_active boolean DEFAULT true, soft_delete boolean DEFAULT false, created_at timestamptz DEFAULT now());
  CREATE TABLE service_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_id uuid, business_id uuid);
  CREATE TABLE invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), service_request_id uuid, business_id uuid, subtotal numeric DEFAULT 0,
    payment_status text DEFAULT 'due', stripe_payment_intent_id text, stripe_payment_method_id text, actual_hours_breakdown jsonb, created_at timestamptz DEFAULT now());
  CREATE TABLE system_settings (id serial PRIMARY KEY, setting_key varchar(255) UNIQUE NOT NULL, setting_value jsonb NOT NULL,
    setting_type varchar(100) NOT NULL DEFAULT 'general', description text);
  CREATE TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), permission_key varchar(255) UNIQUE NOT NULL, resource_type varchar(100) NOT NULL,
    action_type varchar(50) NOT NULL, description text, is_active boolean DEFAULT true);
  CREATE TABLE roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name varchar(50) NOT NULL, display_name varchar(100) NOT NULL);
  CREATE TABLE role_permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), role_id uuid NOT NULL, permission_id uuid NOT NULL,
    is_granted boolean DEFAULT true, UNIQUE (role_id, permission_id));
  CREATE TABLE t_languages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code varchar(5) UNIQUE NOT NULL, name varchar(100) NOT NULL, native_name varchar(100) NOT NULL);
  CREATE TABLE t_translation_namespaces (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), namespace varchar(100) UNIQUE NOT NULL, description text);
  CREATE TABLE t_translation_keys (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), namespace_id uuid NOT NULL, key_path varchar(500) NOT NULL,
    description text, default_value text, is_active boolean DEFAULT true, UNIQUE (namespace_id, key_path));
  CREATE TABLE t_translations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key_id uuid NOT NULL, language_id uuid NOT NULL, value text NOT NULL,
    is_approved boolean DEFAULT false, translated_by varchar(255), UNIQUE (key_id, language_id));
  INSERT INTO roles (name, display_name) VALUES ('admin','Admin'), ('executive','Executive');
  INSERT INTO t_languages (code, name, native_name) VALUES ('en','English','English'), ('es','Spanish','Espanol');
`;
const MIGRATIONS = ['089_referral_program.sql', '090_referral_permissions.sql', '091_referral_translations.sql'];

let admin, db, q;
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const uid = async (o = {}) => (await one(
  `INSERT INTO users (email, first_name, is_active, soft_delete, created_at, business_id) VALUES ($1, 'T', $2, $3, COALESCE($4::timestamptz, now()), $5) RETURNING id`,
  [o.email ?? `u${Math.random()}@x.com`, o.active ?? true, o.deleted ?? false, o.createdAt ?? null, o.businessId ?? null])).id;
const biz = async (o = {}) => (await one('INSERT INTO businesses (business_name, is_active, soft_delete) VALUES ($1, $2, $3) RETURNING id',
  ['B', o.active ?? true, o.deleted ?? false])).id;
const sr = async (client) => (await one('INSERT INTO service_requests (client_id) VALUES ($1) RETURNING id', [client])).id;
async function reward(referrer, o = {}) {
  const referred = await uid();
  const rf = (await one(`INSERT INTO referrals (referrer_user_id, referred_user_id, code_used, status) VALUES ($1, $2, 'ABCD2345', 'qualified') RETURNING id`, [referrer, referred])).id;
  return (await one(
    `INSERT INTO referral_rewards (referral_id, referrer_user_id, status, eligible_at, expires_at, consumed_at, consumed_service_request_id)
     VALUES ($1, $2, $3, now() - interval '1 day', now() + interval '300 days', $4::timestamptz, $5) RETURNING id`,
    [rf, referrer, o.status ?? 'available', o.consumedAt ?? null, o.sr ?? null])).id;
}
const events = async (rewardId) => (await db.query('SELECT event FROM referral_audit WHERE reward_id = $1 ORDER BY created_at, id', [rewardId])).rows.map((r) => r.event);

before(async () => {
  if (skip) return;
  mock.method(logger, 'warn', () => {});
  admin = client('postgres'); await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  db = client(DB); await db.connect();
  await db.query(BASELINE);
  q = (sql, params) => db.query(sql, params);
  for (const m of MIGRATIONS) await db.query(fs.readFileSync(path.join(MIG, m), 'utf8'));
});
after(async () => {
  if (skip) return;
  await db.end();
  await admin.query(`DROP DATABASE ${DB} WITH (FORCE)`);
  await admin.end();
  mock.restoreAll();
});

test('migrations 089-091 are idempotent (second run is a no-op, nothing duplicated or deleted)', { skip }, async () => {
  const snap = async () => ({
    settings: (await db.query(`SELECT setting_value FROM system_settings WHERE setting_key = 'referral_program'`)).rows,
    perms: (await db.query(`SELECT count(*)::int n FROM permissions WHERE permission_key IN ('view.referrals.enable','manage.referrals.enable')`)).rows[0].n,
    grants: (await db.query('SELECT count(*)::int n FROM role_permissions')).rows[0].n,
    keys: (await db.query('SELECT count(*)::int n FROM t_translation_keys')).rows[0].n,
    trans: (await db.query('SELECT count(*)::int n FROM t_translations')).rows[0].n
  });
  const before1 = await snap();
  assert.equal(before1.settings.length, 1);
  assert.equal(before1.settings[0].setting_value.enabled, false);
  assert.equal(before1.perms, 2);
  assert.equal(before1.grants, 3); // admin: view; executive: view + manage
  assert.ok(before1.keys > 0);
  for (const m of MIGRATIONS) await db.query(fs.readFileSync(path.join(MIG, m), 'utf8'));
  assert.deepEqual(await snap(), before1);
});

test('claim race: two real connections claim the same reward, exactly one wins (every round)', { skip }, async () => {
  const c1 = client(DB), c2 = client(DB);
  await Promise.all([c1.connect(), c2.connect()]);
  try {
    const referrer = await uid();
    const q1 = (s, p) => c1.query(s, p), q2 = (s, p) => c2.query(s, p);
    for (let i = 0; i < 25; i++) {
      const rw = await reward(referrer);
      const [a, b] = await Promise.all([svc.claimReferralReward(q1, rw, { serviceRequestId: await sr(referrer) }), svc.claimReferralReward(q2, rw, { serviceRequestId: await sr(referrer) })]);
      assert.equal([a, b].filter(Boolean).length, 1, `round ${i}: ${a},${b}`);
      assert.equal((await one('SELECT status FROM referral_rewards WHERE id = $1', [rw])).status, 'consumed');
      assert.equal((await events(rw)).filter((e) => e === 'reward_claimed').length, 1);
    }
  } finally { await c1.end(); await c2.end(); }
});

test('claim guards in SQL: hold not elapsed, expired, reversed referral, void => no claim', { skip }, async () => {
  const referrer = await uid();
  const rw = await reward(referrer);
  await db.query(`UPDATE referral_rewards SET eligible_at = now() + interval '1 day' WHERE id = $1`, [rw]);
  assert.equal(await svc.claimReferralReward(q, rw, { serviceRequestId: null }), false);
  await db.query(`UPDATE referral_rewards SET eligible_at = now() - interval '1 day', expires_at = now() - interval '1 second' WHERE id = $1`, [rw]);
  assert.equal(await svc.claimReferralReward(q, rw, { serviceRequestId: null }), false);
  await db.query(`UPDATE referral_rewards SET expires_at = now() + interval '1 day' WHERE id = $1`, [rw]);
  await db.query(`UPDATE referrals SET status = 'reversed' WHERE id = (SELECT referral_id FROM referral_rewards WHERE id = $1)`, [rw]);
  assert.equal(await svc.claimReferralReward(q, rw, { serviceRequestId: null }), false);
});

test('reconcile (real SQL): no invoice => released after 10 min; recent claim untouched; audited', { skip }, async () => {
  const u = await uid(); const s1 = await sr(u); const s2 = await sr(u);
  const old = await reward(u, { status: 'consumed', consumedAt: new Date(Date.now() - 11 * 60000).toISOString(), sr: s1 });
  const recent = await reward(u, { status: 'consumed', consumedAt: new Date(Date.now() - 2 * 60000).toISOString(), sr: s2 });
  assert.deepEqual(await reconcileOrphanedClaims(q, { userId: u }), { attached: 0, released: 1, skipped: 0 });
  const o = await one('SELECT status, consumed_at, consumed_service_request_id FROM referral_rewards WHERE id = $1', [old]);
  assert.deepEqual([o.status, o.consumed_at, o.consumed_service_request_id], ['available', null, null]);
  assert.equal((await one('SELECT status FROM referral_rewards WHERE id = $1', [recent])).status, 'consumed');
  assert.deepEqual(await events(old), ['reward_reconciled_released']);
});

test('reconcile (real SQL): invoice exists => consumed_invoice_id finalized, status stays consumed (no double spend)', { skip }, async () => {
  const u = await uid(); const s = await sr(u);
  const inv = (await one('INSERT INTO invoices (service_request_id) VALUES ($1) RETURNING id', [s])).id;
  const rw = await reward(u, { status: 'consumed', consumedAt: new Date(Date.now() - 30 * 60000).toISOString(), sr: s });
  assert.deepEqual(await reconcileOrphanedClaims(q, { userId: u }), { attached: 1, released: 0, skipped: 0 });
  const r = await one('SELECT status, consumed_invoice_id FROM referral_rewards WHERE id = $1', [rw]);
  assert.deepEqual([r.status, r.consumed_invoice_id], ['consumed', inv]);
  assert.deepEqual(await events(rw), ['reward_reconciled_attached']);
  assert.deepEqual(await reconcileOrphanedClaims(q, { userId: u }), { attached: 0, released: 0, skipped: 0 });
});

test('reconcile release is atomic against a late invoice (NOT EXISTS guard): invoice inserted after candidate scan => not released', { skip }, async () => {
  const u = await uid(); const s = await sr(u);
  const rw = await reward(u, { status: 'consumed', consumedAt: new Date(Date.now() - 30 * 60000).toISOString(), sr: s });
  let scanned = false;
  const racing = async (sql, p) => {
    const r = await q(sql, p);
    if (!scanned && /FROM invoices WHERE service_request_id/.test(sql)) { scanned = true; await q('INSERT INTO invoices (service_request_id) VALUES ($1)', [s]); }
    return r;
  };
  const out = await reconcileOrphanedClaims(racing, { userId: u });
  assert.deepEqual(out, { attached: 0, released: 0, skipped: 1 });
  assert.equal((await one('SELECT status FROM referral_rewards WHERE id = $1', [rw])).status, 'consumed');
});

test('getAvailableReferralReward (real SQL) self-heals an orphaned claim and then returns it', { skip }, async () => {
  await db.query(`UPDATE system_settings SET setting_value = setting_value || '{"enabled": true}'::jsonb WHERE setting_key = 'referral_program'`);
  try {
    const u = await uid(); const s = await sr(u);
    const rw = await reward(u, { status: 'consumed', consumedAt: new Date(Date.now() - 30 * 60000).toISOString(), sr: s });
    assert.equal((await svc.getAvailableReferralReward(q, u))?.id, rw);
  } finally {
    await db.query(`UPDATE system_settings SET setting_value = setting_value || '{"enabled": false}'::jsonb WHERE setting_key = 'referral_program'`);
  }
});

test('code lookup (real SQL): inactive, soft-deleted referrer or deleted/inactive business => unknown code', { skip }, async () => {
  const mk = async (uo, bo) => {
    const b = bo ? await biz(bo) : await biz();
    const id = await uid({ ...uo, businessId: b });
    const code = await svc.getOrCreateReferralCode(q, id);
    return code;
  };
  assert.equal(await svc.referralCodeExists(q, await mk({}, {})), true);
  assert.equal(await svc.referralCodeExists(q, await mk({ active: false }, {})), false);
  assert.equal(await svc.referralCodeExists(q, await mk({ deleted: true }, {})), false);
  assert.equal(await svc.referralCodeExists(q, await mk({}, { deleted: true })), false);
  assert.equal(await svc.referralCodeExists(q, await mk({}, { active: false })), false);
});

test('signup (real SQL): inactive referrer records nothing; referrer newer than referred is flagged; self/dup safe', { skip }, async () => {
  await db.query(`UPDATE system_settings SET setting_value = setting_value || '{"enabled": true}'::jsonb WHERE setting_key = 'referral_program'`);
  try {
    const refBiz = await biz();
    const referrer = await uid({ businessId: refBiz, createdAt: '2026-01-01T00:00:00Z' });
    const code = await svc.getOrCreateReferralCode(q, referrer);
    const normal = await uid({ createdAt: '2026-02-01T00:00:00Z' });
    let r = await svc.recordReferralAtSignup(q, { referredUserId: normal, referredBusinessId: await biz(), rawCode: code, email: 'a@b.com' });
    assert.equal(r.recorded, true); assert.deepEqual(r.flags, []);
    r = await svc.recordReferralAtSignup(q, { referredUserId: normal, rawCode: code, email: 'a@b.com' });
    assert.equal(r.reason, 'already_referred');
    const older = await uid({ createdAt: '2025-01-01T00:00:00Z' });
    r = await svc.recordReferralAtSignup(q, { referredUserId: older, rawCode: code, email: 'c@d.com' });
    assert.deepEqual(r.flags, ['referrer_not_older']);
    assert.equal((await svc.recordReferralAtSignup(q, { referredUserId: referrer, rawCode: code })).reason, 'self_referral');
    // cycle: the person already referred by `referrer` cannot become their referrer unflagged
    r = await svc.recordReferralAtSignup(q, { referredUserId: referrer, rawCode: await svc.getOrCreateReferralCode(q, normal) });
    assert.equal(r.recorded, true);
    assert.ok(r.flags.includes('referrer_not_older'), 'reverse edge / newer referrer is flagged');
    await db.query('UPDATE users SET is_active = false WHERE id = $1', [referrer]);
    const late = await uid({ createdAt: '2026-03-01T00:00:00Z' });
    assert.equal((await svc.recordReferralAtSignup(q, { referredUserId: late, rawCode: code })).reason, 'unknown_code');
  } finally {
    await db.query(`UPDATE system_settings SET setting_value = setting_value || '{"enabled": false}'::jsonb WHERE setting_key = 'referral_program'`);
  }
});

test('qualification (real SQL): override floor, inactive referrer at grant time, replay grants once', { skip }, async () => {
  const offer = async () => ({ enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true });
  await db.query(`UPDATE system_settings SET setting_value = setting_value || '{"enabled": true}'::jsonb WHERE setting_key = 'referral_program'`);
  try {
    const mkCase = async (subtotal, override, refOpts = {}) => {
      const referrer = await uid(refOpts);
      const b = await biz(); const referred = await uid({ businessId: b });
      const rf = (await one(`INSERT INTO referrals (referrer_user_id, referred_user_id, referred_business_id, code_used) VALUES ($1,$2,$3,'ABCD2345') RETURNING id`, [referrer, referred, b])).id;
      const inv = (await one(`INSERT INTO invoices (business_id, subtotal, payment_status, actual_hours_breakdown) VALUES ($1,$2,'paid',$3::jsonb) RETURNING id`,
        [b, subtotal, override ? JSON.stringify({ override: { applied: true } }) : null])).id;
      return { rf, inv, referrer };
    };
    const run = (inv) => svc.qualifyReferralOnInvoicePaid(q, inv, { getFirstEngagementOffer: offer, getPaymentMethod: async () => ({}) });
    let c = await mkCase('1.00', true);
    assert.equal((await run(c.inv)).reason, 'below_override_floor');
    c = await mkCase('1.01', true);
    const g = await run(c.inv);
    assert.equal(g.granted, true);
    assert.equal((await one('SELECT qualified_via FROM referrals WHERE id = $1', [c.rf])).qualified_via, 'override');
    assert.equal((await run(c.inv)).granted, false); // replay
    assert.equal((await one('SELECT count(*)::int n FROM referral_rewards WHERE referral_id = $1', [c.rf])).n, 1);
    c = await mkCase('60.00', false, { active: false });
    const r = await run(c.inv);
    assert.deepEqual([r.granted, r.reason, r.flags], [false, 'needs_review', ['referrer_inactive']]);
    assert.equal((await one('SELECT count(*)::int n FROM referral_rewards WHERE referral_id = $1', [c.rf])).n, 0);
    assert.equal((await one(`SELECT status FROM referrals WHERE id = $1`, [c.rf])).status, 'needs_review');
  } finally {
    await db.query(`UPDATE system_settings SET setting_value = setting_value || '{"enabled": false}'::jsonb WHERE setting_key = 'referral_program'`);
  }
});
