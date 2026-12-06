-- 089_referral_program.sql
-- Client referral program (PRP docs/PRPs/referral-program.md). Every client user gets a personal
-- code (users.referral_code, created lazily by referralService.getOrCreateReferralCode - NOT
-- backfilled here). A referred user who pays their first qualifying invoice earns the referrer a
-- one-time price credit (referral_rewards) on a future invoice. No cash, no payout.
--
-- Adds: users.referral_code (+ partial unique index); referrals; referral_rewards (UNIQUE
-- referral_id => idempotent grant); referral_audit (append-only); system_settings 'referral_program'
-- seeded DISABLED (enabled:false) so shipping this migration changes nothing until staff enable it.
-- Idempotent: IF NOT EXISTS / DO $$ guards / ON CONFLICT DO NOTHING.
-- Companion code: backend/services/referralService.js (+ routes/client/referrals.js,
-- routes/admin/referrals.js, engagementPricing.js, lifecycle.js, payments.js, emailVerification.js).
--
-- ROLLBACK (only if abandoning; pg_dump first per CLAUDE.md; never alter issued invoices):
--   DROP TABLE IF EXISTS referral_audit, referral_rewards, referrals;
--   DROP INDEX IF EXISTS idx_users_referral_code;
--   ALTER TABLE users DROP COLUMN IF EXISTS referral_code;
--   DELETE FROM system_settings WHERE setting_key = 'referral_program';

ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code varchar(8);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code
  ON users (referral_code) WHERE referral_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_user_id uuid NOT NULL REFERENCES users(id),
  referred_user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  referred_business_id uuid REFERENCES businesses(id) ON DELETE SET NULL,
  code_used varchar(8) NOT NULL,
  status varchar(24) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','paid_pending_hold','qualified','needs_review','rejected','reversed')),
  reject_reason text,
  signup_ip_hash varchar(128),
  signup_email_norm varchar(320),
  review_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  qualified_via varchar(16),
  created_at timestamptz NOT NULL DEFAULT now(),
  qualified_at timestamptz,
  qualifying_invoice_id uuid REFERENCES invoices(id) ON DELETE SET NULL,
  qualifying_payment_intent_id varchar(255),
  CONSTRAINT referrals_no_self_referral CHECK (referrer_user_id <> referred_user_id)
);

CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals (referrer_user_id);
CREATE INDEX IF NOT EXISTS idx_referrals_referred_business ON referrals (referred_business_id);
CREATE INDEX IF NOT EXISTS idx_referrals_status ON referrals (status);
CREATE INDEX IF NOT EXISTS idx_referrals_qualifying_invoice ON referrals (qualifying_invoice_id);
CREATE INDEX IF NOT EXISTS idx_referrals_qualifying_pi ON referrals (qualifying_payment_intent_id);

CREATE TABLE IF NOT EXISTS referral_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referral_id uuid NOT NULL UNIQUE REFERENCES referrals(id),
  referrer_user_id uuid NOT NULL REFERENCES users(id),
  status varchar(16) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','available','consumed','void','expired')),
  eligible_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_invoice_id uuid REFERENCES invoices(id) ON DELETE SET NULL,
  consumed_service_request_id uuid REFERENCES service_requests(id) ON DELETE SET NULL,
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_referral_rewards_referrer ON referral_rewards (referrer_user_id);
CREATE INDEX IF NOT EXISTS idx_referral_rewards_status ON referral_rewards (status);
CREATE INDEX IF NOT EXISTS idx_referral_rewards_consumed_invoice ON referral_rewards (consumed_invoice_id);

-- Append-only: application code only ever INSERTs. actor_id is a staff/client uuid (no FK: it can
-- point at employees OR users depending on actor_type).
CREATE TABLE IF NOT EXISTS referral_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referral_id uuid REFERENCES referrals(id),
  reward_id uuid REFERENCES referral_rewards(id),
  event varchar(64) NOT NULL,
  actor_type varchar(16) NOT NULL CHECK (actor_type IN ('system','employee','client')),
  actor_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_referral_audit_referral ON referral_audit (referral_id);
CREATE INDEX IF NOT EXISTS idx_referral_audit_reward ON referral_audit (reward_id);

INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
VALUES (
  'referral_program',
  '{"enabled": false, "holdDays": 14, "rewardExpiryDays": 365, "maxAvailableRewardsPerReferrer": 3, "maxLifetimeRewardsPerReferrer": null}'::jsonb,
  'referral',
  'Client referral program: enabled flag, hold days before a reward is usable, reward expiry, per-referrer caps (null lifetime cap = unlimited).'
)
ON CONFLICT (setting_key) DO NOTHING;
