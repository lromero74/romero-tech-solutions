-- Pass-2 sweep, Medium: per-email attempt counting for trial verification
-- codes. A 6-digit code with unlimited guesses falls to enumeration behind
-- only a shared IP limiter.
ALTER TABLE trial_email_verifications
  ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
