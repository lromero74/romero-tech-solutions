-- 093_fleet_reports_permissions.sql
-- Fleet reports RBAC (companion: backend/routes/admin/fleetReports.js).
--   view.fleet_reports.enable -> staff fleet report + CSV export across businesses (executive, admin)
-- Idempotent. Mirrors 090_referral_permissions.sql (unique key: permission_key;
-- role_permissions unique key: (role_id, permission_id)).
--
-- ROLLBACK:
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key = 'view.fleet_reports.enable');
--   DELETE FROM permissions WHERE permission_key = 'view.fleet_reports.enable';

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('view.fleet_reports.enable', 'fleet_reports', 'view', 'View fleet health, uptime and patch-compliance reports across businesses and export them as CSV', true)
ON CONFLICT (permission_key) DO NOTHING;

DO $$
DECLARE
  admin_role_id UUID;
  executive_role_id UUID;
BEGIN
  SELECT id INTO admin_role_id FROM roles WHERE name = 'admin' LIMIT 1;
  SELECT id INTO executive_role_id FROM roles WHERE name = 'executive' LIMIT 1;

  IF admin_role_id IS NOT NULL THEN
    INSERT INTO role_permissions (role_id, permission_id, is_granted)
    SELECT admin_role_id, id, true FROM permissions WHERE permission_key = 'view.fleet_reports.enable'
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;

  IF executive_role_id IS NOT NULL THEN
    INSERT INTO role_permissions (role_id, permission_id, is_granted)
    SELECT executive_role_id, id, true FROM permissions WHERE permission_key = 'view.fleet_reports.enable'
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;
END $$;
