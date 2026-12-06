-- 090_referral_permissions.sql
-- Referral program RBAC (companion: backend/routes/admin/referrals.js).
--   view.referrals.enable   -> list referrals + read settings   (executive, admin)
--   manage.referrals.enable -> approve/reject/void + save settings (executive only)
-- Idempotent. Mirrors 074_add_remote_control_sessions.sql (unique key: permission_key;
-- role_permissions unique key: (role_id, permission_id)).
--
-- ROLLBACK:
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key IN ('view.referrals.enable','manage.referrals.enable'));
--   DELETE FROM permissions WHERE permission_key IN ('view.referrals.enable','manage.referrals.enable');

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('view.referrals.enable', 'referrals', 'view', 'View client referrals, rewards and referral program settings', true),
  ('manage.referrals.enable', 'referrals', 'manage', 'Approve/reject referrals, void rewards and change referral program settings', true)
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
    SELECT admin_role_id, id, true FROM permissions WHERE permission_key = 'view.referrals.enable'
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;

  IF executive_role_id IS NOT NULL THEN
    INSERT INTO role_permissions (role_id, permission_id, is_granted)
    SELECT executive_role_id, id, true FROM permissions
     WHERE permission_key IN ('view.referrals.enable', 'manage.referrals.enable')
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;
END $$;
