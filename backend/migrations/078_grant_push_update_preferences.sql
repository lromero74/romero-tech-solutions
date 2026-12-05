-- Migration 078: Grant push_notifications.update_preferences to non-admin roles
-- Purpose: The Notifications push-prefs save (PUT /api/push/preferences) is
--   gated by push_notifications.update_preferences, but the original push
--   migration granted it to executive/admin only (manager got send_test +
--   view_preferences; sales/technician got view-only). Every employee must be
--   able to save their own push preferences from the account-menu
--   Notifications modal, so extend the grant to manager/sales/technician.
--   view_preferences is included idempotently; no new permissions rows needed.
-- Companion code: src/components/admin/AdminEmployees_Modals/EmployeeNotificationsModal.tsx
-- Created: 2026-12-04

-- Ensure the permission rows exist (idempotent; created by the push migration).
INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('push_notifications.view_preferences', 'push_notifications', 'view_preferences', 'View push notification preferences', true),
  ('push_notifications.update_preferences', 'push_notifications', 'update_preferences', 'Update push notification preferences', true)
ON CONFLICT (permission_key) DO NOTHING;

-- Grant view + update preferences to manager, sales, technician.
-- Executive/admin already hold all push permissions (implicitly + explicitly).
INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('manager', 'sales', 'technician')
  AND p.permission_key IN (
    'push_notifications.view_preferences',
    'push_notifications.update_preferences'
  )
ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
