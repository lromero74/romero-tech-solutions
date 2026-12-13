-- 113_scheduled_maintenance_runs.sql
-- Scheduled host maintenance windows (docs/PRPs/host-maintenance-window.md, "Decisions" 2 and 3).
-- An employee schedules a Run or Preview for a device at a future time; a 60 s tick dispatches the
-- normal run_maintenance_window command when it is due (inside a 30 minute grace period, else the
-- row is marked 'missed' and an alert is raised; never retried automatically).
--
--   scheduled_maintenance_runs
--       status: queued -> dispatched -> done | failed ; queued -> cancelled ; queued -> missed
--       command_id            agent_commands.id once dispatched (uuid, no FK: commands are pruned)
--       suppression_window_id maintenance_windows.id that mutes alerts around the planned run
--       created_by            employee uuid, plain column like maintenance_windows.created_by
--       outcome_note          why a row ended failed / missed (never shown to clients)
--
-- No new permission: reuses execute.maintenance_window.enable (migration 110).
--
-- Companion code:
--   backend/services/scheduledMaintenanceService.js   (schedule, cancel, list, tick, completion, alerts)
--   backend/routes/agents/maintenanceSchedule.js      (staff-only routes)
--   backend/services/hostMaintenanceService.js        (completion hook)
--   backend/routes/agents/commands.js                 (completion hook at the result handler)
--   backend/server.js                                 (starts the 60 s tick)
--
-- Rollback:
--   DROP TABLE IF EXISTS scheduled_maintenance_runs;

BEGIN;

CREATE TABLE IF NOT EXISTS scheduled_maintenance_runs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_device_id       uuid NOT NULL REFERENCES agent_devices(id) ON DELETE CASCADE,
  run_at                timestamptz NOT NULL,
  dry_run               boolean NOT NULL DEFAULT false,
  status                varchar(20) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'dispatched', 'cancelled', 'done', 'failed', 'missed')),
  created_by            uuid NOT NULL,
  command_id            uuid NULL,
  suppression_window_id uuid NULL,
  reason                text NOT NULL,
  outcome_note          text NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  dispatched_at         timestamptz NULL,
  finished_at           timestamptz NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_maintenance_runs_due
  ON scheduled_maintenance_runs (status, run_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_maintenance_runs_device
  ON scheduled_maintenance_runs (agent_device_id);
CREATE INDEX IF NOT EXISTS idx_scheduled_maintenance_runs_command
  ON scheduled_maintenance_runs (command_id) WHERE command_id IS NOT NULL;

COMMIT;
