-- 115_service_auto_restart.sql
-- Safe automatic restart of critical services (docs/PRPs/service-recovery.md, slice B).
-- The SERVER decides (60 s sweep over each opted-in device's latest metrics); the agent is unchanged
-- and receives an ordinary restart_service command (slice A pipeline, same open-command guard).
--
--   agent_devices.auto_restart_enabled     per-device opt-in, default false (needs service_restart_enabled)
--   agent_devices.auto_restart_enabled_by  employee who switched it on; requested_by/approved_by of
--                                          every automatic command (agent_commands.requested_by is
--                                          NOT NULL). Null/unknown => the sweep never attempts.
--   service_recovery_state                 per device + service: when it was first seen down, how many
--                                          failed attempts, last attempt/command, whether we gave up.
--
-- Also adds permission modify.service_auto_restart.enable, granted explicitly to executive and
-- manager (backend checks read role_permissions).
--
-- Companion code:
--   backend/services/serviceAutoRestart.js   (pure decision + sweep + 60 s tick, wired in server.js)
--   backend/utils/serviceRestart.js          (insertRestartCommand, setServiceAutoRestartEnabled)
--   backend/routes/agents/devices.js         (PUT /:agent_id/service-auto-restart, staff-only payload field)
--
-- Rollback:
--   DROP TABLE IF EXISTS service_recovery_state;
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key = 'modify.service_auto_restart.enable');
--   DELETE FROM permissions WHERE permission_key = 'modify.service_auto_restart.enable';
--   ALTER TABLE agent_devices DROP COLUMN IF EXISTS auto_restart_enabled_by;
--   ALTER TABLE agent_devices DROP COLUMN IF EXISTS auto_restart_enabled;

BEGIN;

ALTER TABLE agent_devices
  ADD COLUMN IF NOT EXISTS auto_restart_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE agent_devices
  ADD COLUMN IF NOT EXISTS auto_restart_enabled_by uuid REFERENCES employees(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS service_recovery_state (
  agent_device_id uuid NOT NULL REFERENCES agent_devices(id) ON DELETE CASCADE,
  service_name    varchar(255) NOT NULL,
  down_since      timestamptz,
  attempts        integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  last_command_id uuid,
  gave_up         boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (agent_device_id, service_name)
);

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('modify.service_auto_restart.enable', 'service_auto_restart', 'modify',
   'Switch automatic restart of critical services on or off per device', true)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('executive', 'manager')
  AND p.permission_key = 'modify.service_auto_restart.enable'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;

COMMIT;
