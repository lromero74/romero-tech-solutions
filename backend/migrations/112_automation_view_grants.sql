-- 112_automation_view_grants.sql
-- Every /api/automation route now requires a permission (backend/routes/automation.js). Admin,
-- executive and manager already hold the keys they use; technician held none, so grant the
-- three read keys to keep their read access. Creating, changing and running stay as they are.
--
-- Rollback:
--   DELETE FROM role_permissions
--    WHERE role_id IN (SELECT id FROM roles WHERE name = 'technician')
--      AND permission_id IN (SELECT id FROM permissions WHERE permission_key IN
--        ('view.automation_scripts.enable', 'view.automation_policies.enable', 'view.policy_executions.enable'));

BEGIN;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name = 'technician'
  AND p.permission_key IN
    ('view.automation_scripts.enable', 'view.automation_policies.enable', 'view.policy_executions.enable')
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;

COMMIT;
