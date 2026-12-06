-- 099_backup_cert_alert_switches.sql
-- Staff enable/disable switches for the two automatic alert sources added in v1.118.0:
--   backupEnabled      -> backup-issue alerts   (backupCertAlerts.processBackupMetric)
--   certificateEnabled -> certificate-expiry alerts (backupCertAlerts.processCertificatePayload)
-- Seeded ON/ON so behaviour is unchanged until staff switch one off. Idempotent.
-- Permission manage.alert_rules.enable (executive, admin) gates the PUT; the settings are
-- readable with view.alert_incidents.enable OR manage.alert_rules.enable.
-- Companion code: backend/services/alertRuleSettings.js, backend/routes/admin/alertRules.js,
-- src/components/admin/AlertRuleSwitches.tsx (rendered in AlertHistoryDashboard).
--
-- ROLLBACK:
--   DELETE FROM system_settings WHERE setting_key = 'backup_cert_alerts';
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key = 'manage.alert_rules.enable');
--   DELETE FROM permissions WHERE permission_key = 'manage.alert_rules.enable';

INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
VALUES (
  'backup_cert_alerts',
  '{"backupEnabled": true, "certificateEnabled": true}'::jsonb,
  'alerts',
  'Automatic alert switches: backupEnabled (backup-issue alerts) and certificateEnabled (certificate-expiry alerts). Both default on.'
)
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('manage.alert_rules.enable', 'alert_rules', 'manage', 'Turn automatic alert sources (backup issues, certificate expiry) on or off', true)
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
    SELECT admin_role_id, id, true FROM permissions WHERE permission_key = 'manage.alert_rules.enable'
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;

  IF executive_role_id IS NOT NULL THEN
    INSERT INTO role_permissions (role_id, permission_id, is_granted)
    SELECT executive_role_id, id, true FROM permissions WHERE permission_key = 'manage.alert_rules.enable'
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;
END $$;
