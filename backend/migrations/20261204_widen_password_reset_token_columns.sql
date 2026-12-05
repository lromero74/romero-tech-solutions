-- Migration: widen password_reset_tokens columns for client setup-invite JWTs
-- Created: 2026-12-04
--
-- Bug: setup-invite rows store the signed JWT in reset_token and the
-- 'CLIENT_SETUP_INVITE' marker (19 chars) in reset_code. But reset_token was
-- VARCHAR(255) (a signed invite JWT runs ~230+ chars and grows with email
-- length) and reset_code was VARCHAR(10), so every setup-invite INSERT failed
-- with "value too long for type character varying(10)" and the admin
-- "Send setup invitation" action always 500'd. The 6-digit reset-code flow is
-- unaffected (codes are 6 chars, tokens there are shorter hashes).
--
-- Fix: widen reset_token to TEXT and reset_code to VARCHAR(32). Both are
-- widen-only alterations (no table rewrite, no index changes: the only
-- constraints are the PK on id and UNIQUE on email).
--
-- Idempotent: re-running is a no-op type change to the same types.

BEGIN;

ALTER TABLE password_reset_tokens
  ALTER COLUMN reset_token TYPE TEXT,
  ALTER COLUMN reset_code TYPE VARCHAR(32);

COMMIT;
