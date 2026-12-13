-- 114_service_restart.sql
-- Restart a monitored service from the dashboard (docs/PRPs/service-recovery.md, slice A).
-- The server sends only the service name exactly as the agent reported it; the agent restarts
-- it only if the name is in its own current monitored list.
--
--   agent_devices.service_restart_enabled
--       per-device switch, default false: shipping the code changes nothing until staff enable it.
--   agent_commands_one_open_service_restart
--       at most one open restart_service per device + service (race-free BUSY check).
--
-- Also adds permission execute.service_restart.enable for executive and manager (backend checks
-- read role_permissions, so both grants are explicit). It also guards the per-device switch.
--
-- Companion code:
--   backend/utils/serviceRestart.js
--   backend/routes/agents/commands.js   (restart_service request)
--   backend/routes/agents/devices.js    (switch route, staff-only payload field)
--
-- Rollback:
--   DROP INDEX IF EXISTS agent_commands_one_open_service_restart;
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key = 'execute.service_restart.enable');
--   DELETE FROM permissions WHERE permission_key = 'execute.service_restart.enable';
--   ALTER TABLE agent_devices DROP COLUMN IF EXISTS service_restart_enabled;

BEGIN;

ALTER TABLE agent_devices
  ADD COLUMN IF NOT EXISTS service_restart_enabled boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS agent_commands_one_open_service_restart
  ON agent_commands (agent_device_id, (command_params->>'service'))
  WHERE command_type = 'restart_service'
    AND status IN ('pending', 'delivered', 'executing');

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('execute.service_restart.enable', 'service_restart', 'execute',
   'Restart a monitored service on a device and switch that ability on or off per device', true)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('executive', 'manager')
  AND p.permission_key = 'execute.service_restart.enable'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;

COMMIT;
