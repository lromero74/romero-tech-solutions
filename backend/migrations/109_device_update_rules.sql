-- 109_device_update_rules.sql
-- Per-device "Package update rules". Linux hosts differ (e.g. a host running many
-- containers must not be updated through the host package manager), so which
-- package managers may be used for updates is an admin-configurable property of
-- each device, enforced server-side when update_packages commands are enqueued.
--
--   blocked_update_managers  package managers an admin has blocked for updates
--                            on this device (names from utils/updateRules.js)
--   update_block_hint        optional plain-text note shown to staff when blocked
--   containers_detected      optional heartbeat field from the agent; NULL until an
--                            agent reports it (older agents send nothing and
--                            COALESCE keeps the prior value). Suggestion only,
--                            never auto-applies a rule.
--
-- Also adds permission modify.device_update_rules.enable, granted to the
-- executive and manager roles (backend permission checks read role_permissions
-- explicitly, so the executive grant is required).
--
-- Companion code:
--   backend/utils/updateRules.js              (sanitizers, assertUpdateAllowed)
--   backend/routes/agents/commands.js         (enforcement on update_packages)
--   backend/routes/agents/devices.js          (PUT /:agent_id/update-rules)
--   backend/routes/agents/devices.js          (employee-only payload fields)
--   backend/routes/agents/registration.js     (heartbeat containers_detected)
--   src/components/admin/agent-details/DeviceUpdateRulesCard.tsx
--
-- Rollback:
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key = 'modify.device_update_rules.enable');
--   DELETE FROM permissions WHERE permission_key = 'modify.device_update_rules.enable';
--   ALTER TABLE agent_devices
--     DROP COLUMN IF EXISTS blocked_update_managers,
--     DROP COLUMN IF EXISTS update_block_hint,
--     DROP COLUMN IF EXISTS containers_detected;

BEGIN;

ALTER TABLE agent_devices
  ADD COLUMN IF NOT EXISTS blocked_update_managers text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS update_block_hint text,
  ADD COLUMN IF NOT EXISTS containers_detected boolean;

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('modify.device_update_rules.enable', 'device_update_rules', 'modify',
   'Configure per-device package update rules (blocked package managers and hint)', true)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('executive', 'manager')
  AND p.permission_key = 'modify.device_update_rules.enable'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;

COMMIT;
