-- 111_send_agent_commands_grants.sql
-- POST /api/agents/:id/commands now requires send.agent_commands.enable for staff
-- (backend/utils/commandPolicy.js, backend/routes/agents/commands.js). It was granted to the
-- admin role only, and backend permission checks read role_permissions with no executive
-- shortcut, so grant it to the roles that send commands today. Sales is left out on purpose.
--
-- Rollback (restores "admin only"):
--   DELETE FROM role_permissions
--    WHERE role_id IN (SELECT id FROM roles WHERE name IN ('executive', 'manager', 'technician'))
--      AND permission_id = (SELECT id FROM permissions WHERE permission_key = 'send.agent_commands.enable');

BEGIN;

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES ('send.agent_commands.enable', 'agent_commands', 'send', 'Send remote commands to agent devices', true)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('executive', 'manager', 'technician')
  AND p.permission_key = 'send.agent_commands.enable'
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;

COMMIT;
