-- 110_host_maintenance_window.sql
-- Host-declared maintenance windows (docs/PRPs/host-maintenance-window.md).
-- The host owner declares the procedure locally; the agent only reports facts, and the
-- server can only ask it to run (or preview) that procedure.
--
--   agent_devices.maintenance_window_available / _dry_run / _requires_approval
--       optional heartbeat booleans; NULL until an agent reports them.
--   agent_commands.approved_at
--       when a second person approved a command (IF NOT EXISTS: may already be there).
--   agent_commands_one_active_maintenance
--       at most one open maintenance run per device (race-free BUSY check).
--
-- Also adds permission execute.maintenance_window.enable for executive and manager
-- (backend checks read role_permissions, so both grants are explicit).
--
-- Companion code:
--   backend/utils/maintenanceWindow.js
--   backend/services/hostMaintenanceService.js
--   backend/routes/agents/commands.js        (request, approve, reject, pickup filter)
--   backend/routes/agents/devices.js         (employee-only payload fields)
--   backend/routes/agents/registration.js    (heartbeat facts)
--   src/components/admin/agent-details/HostMaintenanceCard.tsx
--
-- Rollback:
--   DROP INDEX IF EXISTS agent_commands_one_active_maintenance;
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key = 'execute.maintenance_window.enable');
--   DELETE FROM permissions WHERE permission_key = 'execute.maintenance_window.enable';
--   ALTER TABLE agent_devices
--     DROP COLUMN IF EXISTS maintenance_window_available,
--     DROP COLUMN IF EXISTS maintenance_window_dry_run,
--     DROP COLUMN IF EXISTS maintenance_window_requires_approval;
--   (approved_at is left in place.)

BEGIN;

ALTER TABLE agent_devices
  ADD COLUMN IF NOT EXISTS maintenance_window_available boolean,
  ADD COLUMN IF NOT EXISTS maintenance_window_dry_run boolean,
  ADD COLUMN IF NOT EXISTS maintenance_window_requires_approval boolean;

ALTER TABLE agent_commands
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS agent_commands_one_active_maintenance
  ON agent_commands (agent_device_id)
  WHERE command_type = 'run_maintenance_window'
    AND status IN ('pending', 'delivered', 'executing');

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('execute.maintenance_window.enable', 'maintenance_window', 'execute',
   'Preview, run and approve a host-declared maintenance procedure on a device', true)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('executive', 'manager')
  AND p.permission_key = 'execute.maintenance_window.enable'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;

COMMIT;
