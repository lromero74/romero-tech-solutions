-- 116_service_recovery_flap_guard.sql
-- Flap guard for automatic service restart (docs/PRPs/service-recovery.md, slice B).
-- Some auto-start services (e.g. Windows BITS, WMI) legitimately stop themselves when idle, so a
-- successful restart resets the failure budget and would repeat roughly hourly forever. Per device +
-- service we now count SUCCESSFUL automatic restarts in a rolling 24 h window (limit 2). At the limit the
-- sweep stops attempting, raises ONE critical alert + ONE 'service_auto_restart.paused' audit row, and
-- stays quiet until 24 h after the first counted restart; then counting starts fresh.
--
--   restarts_in_window     successful automatic restarts counted in the current window
--   restarts_window_start  when the first counted restart in the window succeeded (null = no window)
--   flap_alerted           the paused alert/audit for this window has already been raised
-- These survive the "service seen running" reset (that is the point of the guard).
--
-- Companion code:
--   backend/services/serviceAutoRestart.js        (decideAutoRestart 'paused', outcome counting, UPSERT)
--   backend/services/serviceAutoRestart.test.js
--
-- Rollback:
--   ALTER TABLE service_recovery_state DROP COLUMN IF EXISTS flap_alerted;
--   ALTER TABLE service_recovery_state DROP COLUMN IF EXISTS restarts_window_start;
--   ALTER TABLE service_recovery_state DROP COLUMN IF EXISTS restarts_in_window;

BEGIN;

ALTER TABLE service_recovery_state
  ADD COLUMN IF NOT EXISTS restarts_in_window    integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS restarts_window_start timestamptz,
  ADD COLUMN IF NOT EXISTS flap_alerted          boolean NOT NULL DEFAULT false;

COMMIT;
