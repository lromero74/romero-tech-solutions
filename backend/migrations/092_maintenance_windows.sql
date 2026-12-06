-- 092_maintenance_windows.sql
-- Alert suppression during planned maintenance (companions:
--   backend/services/maintenanceWindowService.js, backend/routes/admin/maintenanceWindows.js,
--   alertHistoryService.js / alertEscalationService.js / alertNotificationService.js gating).
-- A window covers one device (agent_device_id set) or a whole business (agent_device_id NULL);
-- business_id NULL = every business (staff-only). Alerts raised while a window is active are
-- still recorded in alert_history but flagged suppressed_by_maintenance and never routed/escalated.
--   view.maintenance_windows.enable   -> list windows   (executive, admin)
--   manage.maintenance_windows.enable -> create/cancel   (executive, admin)
-- Idempotent. Mirrors 090_referral_permissions.sql.
--
-- ROLLBACK:
--   ALTER TABLE alert_history DROP COLUMN IF EXISTS suppressed_by_maintenance, DROP COLUMN IF EXISTS maintenance_window_id;
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key IN ('view.maintenance_windows.enable','manage.maintenance_windows.enable'));
--   DELETE FROM permissions WHERE permission_key IN ('view.maintenance_windows.enable','manage.maintenance_windows.enable');
--   DROP TABLE IF EXISTS maintenance_windows;

CREATE TABLE IF NOT EXISTS maintenance_windows (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     UUID NULL REFERENCES businesses(id) ON DELETE CASCADE,
  agent_device_id UUID NULL REFERENCES agent_devices(id) ON DELETE CASCADE,
  starts_at       TIMESTAMPTZ NOT NULL,
  ends_at         TIMESTAMPTZ NOT NULL,
  reason          TEXT NOT NULL,
  created_by      UUID NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at    TIMESTAMPTZ NULL,
  CONSTRAINT maintenance_windows_range_chk CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_maintenance_windows_business_range
  ON maintenance_windows (business_id, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_maintenance_windows_device
  ON maintenance_windows (agent_device_id) WHERE agent_device_id IS NOT NULL;

ALTER TABLE alert_history ADD COLUMN IF NOT EXISTS suppressed_by_maintenance BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE alert_history ADD COLUMN IF NOT EXISTS maintenance_window_id UUID NULL;

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('view.maintenance_windows.enable', 'maintenance_windows', 'view', 'View scheduled maintenance windows (alert suppression)', true),
  ('manage.maintenance_windows.enable', 'maintenance_windows', 'manage', 'Schedule and cancel maintenance windows that suppress alert notifications', true)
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
    SELECT admin_role_id, id, true FROM permissions
     WHERE permission_key IN ('view.maintenance_windows.enable', 'manage.maintenance_windows.enable')
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;

  IF executive_role_id IS NOT NULL THEN
    INSERT INTO role_permissions (role_id, permission_id, is_granted)
    SELECT executive_role_id, id, true FROM permissions
     WHERE permission_key IN ('view.maintenance_windows.enable', 'manage.maintenance_windows.enable')
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;
END $$;
