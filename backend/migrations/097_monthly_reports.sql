-- 097_monthly_reports.sql
-- Monthly client health report (companions: backend/services/monthlyReportService.js,
-- backend/services/monthlyReportDelivery.js, backend/routes/admin/monthlyReports.js).
--   businesses.monthly_report_enabled  per-business opt-in. DEFAULT false: nothing is emailed until staff turn it on.
--   monthly_report_log                 one row per (business, month). UNIQUE(business_id, period_start) is the
--                                      once-per-month guarantee: the sender claims a month with
--                                      INSERT ... ON CONFLICT DO NOTHING RETURNING before sending.
--   manage.monthly_reports.enable      toggle the setting + send test copies (executive only; viewing uses the
--                                      existing view.fleet_reports.enable from 093).
-- Idempotent. Mirrors 090_referral_permissions.sql (permissions key: permission_key; role_permissions key: (role_id, permission_id)).
--
-- ROLLBACK:
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key = 'manage.monthly_reports.enable');
--   DELETE FROM permissions WHERE permission_key = 'manage.monthly_reports.enable';
--   DROP TABLE IF EXISTS monthly_report_log;
--   ALTER TABLE businesses DROP COLUMN IF EXISTS monthly_report_enabled;

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS monthly_report_enabled BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS monthly_report_log (
  id BIGSERIAL PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  period_start DATE NOT NULL,            -- first Pacific calendar day of the reported month
  period_end DATE NOT NULL,              -- last Pacific calendar day of the reported month (inclusive)
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,                   -- set when sending finished (any final status)
  recipient_count INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'sending'
    CHECK (status IN ('sending', 'sent', 'partial', 'failed', 'no_recipients')),
  CONSTRAINT monthly_report_log_business_period_key UNIQUE (business_id, period_start)
);

CREATE INDEX IF NOT EXISTS idx_monthly_report_log_claimed ON monthly_report_log (claimed_at DESC);

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('manage.monthly_reports.enable', 'monthly_reports', 'manage', 'Turn monthly client health reports on or off per business and send test copies to yourself', true)
ON CONFLICT (permission_key) DO NOTHING;

DO $$
DECLARE
  executive_role_id UUID;
BEGIN
  SELECT id INTO executive_role_id FROM roles WHERE name = 'executive' LIMIT 1;

  IF executive_role_id IS NOT NULL THEN
    INSERT INTO role_permissions (role_id, permission_id, is_granted)
    SELECT executive_role_id, id, true FROM permissions WHERE permission_key = 'manage.monthly_reports.enable'
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;
END $$;
