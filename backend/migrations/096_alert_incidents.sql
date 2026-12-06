-- 096_alert_incidents.sql
-- Alert incidents: an INTERNAL-ONLY tracked-work record that groups serious monitoring alerts so a
-- technician can acknowledge / assign / note / resolve them. Opt-in: system_settings
-- 'alert_ticket_automation' is seeded DISABLED, so shipping this migration changes nothing until
-- staff enable it. Idempotent (IF NOT EXISTS / ON CONFLICT / DO $$ guards).
-- Companion code: backend/services/alertIncidentService.js, backend/routes/admin/alertIncidents.js,
-- hooks in alertHistoryService.createAlert + alertEscalationService.processHealthCheckResult
-- (after the maintenance-suppression check) and alertHistoryService.resolveAlert,
-- UI src/components/admin/AlertIncidents.tsx (rendered in AlertHistoryDashboard).
--
-- WHY service_requests ARE NOT USED (decided 2026-12-06; do NOT retry without redesign):
--   1. service_requests.client_id / created_by_user_id are NOT NULL REFERENCES users(id) and there is
--      no system/automation user, so an auto ticket would be attributed to a real client person
--      (service_location_id is also required).
--   2. engagementPricing.isFirstEngagement() counts every non-deleted, non-cancelled request for the
--      client_id, so an auto ticket would silently cost the client's first real request its
--      first-engagement offer (and referral reward logic keys off the same flow).
--   3. routes/client/serviceRequests.js blocks creation at 5 open requests per client_id; a flapping
--      device could lock the client out of submitting real requests.
--   4. Client list/detail queries (business_id + client_id) show the row in the /clogin portal, and
--      closing it with reason "Complete" generates an invoice.
--   5. Making it safe needs an is_automated column filtered in ~10 client/billing/scheduler queries:
--      a broad billing + tenant-visibility change. (Raw INSERTs do NOT email the client; that was
--      not the blocker.) Migration 042's alert_ticket_* objects target a non-existent table
--      (agent_alert_history) and are unrelated.
--
-- alert_history.id is SERIAL (integer); employees.id / agent_devices.id / businesses.id are UUID.
--
-- ROLLBACK (pg_dump first):
--   DROP TABLE IF EXISTS alert_incident_notes, alert_incident_alerts, alert_incidents;
--   DELETE FROM system_settings WHERE setting_key = 'alert_ticket_automation';
--   DELETE FROM role_permissions WHERE permission_id IN
--     (SELECT id FROM permissions WHERE permission_key IN ('view.alert_incidents.enable','manage.alert_incidents.enable'));
--   DELETE FROM permissions WHERE permission_key IN ('view.alert_incidents.enable','manage.alert_incidents.enable');

CREATE TABLE IF NOT EXISTS alert_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_device_id uuid NOT NULL REFERENCES agent_devices(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  category text NOT NULL,
  severity varchar(20) NOT NULL,
  title text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','acknowledged','resolved')),
  assigned_employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  first_alert_id integer REFERENCES alert_history(id) ON DELETE SET NULL,
  last_alert_id integer REFERENCES alert_history(id) ON DELETE SET NULL,
  alert_count integer NOT NULL DEFAULT 1 CHECK (alert_count >= 1),
  opened_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  resolved_by uuid REFERENCES employees(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alert_incidents_business_status ON alert_incidents (business_id, status);
CREATE INDEX IF NOT EXISTS idx_alert_incidents_device_category_status
  ON alert_incidents (agent_device_id, category, status);

-- Every alert belongs to at most one incident.
CREATE TABLE IF NOT EXISTS alert_incident_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id integer NOT NULL UNIQUE REFERENCES alert_history(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL REFERENCES alert_incidents(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alert_incident_alerts_incident ON alert_incident_alerts (incident_id);

-- Notes: author NULL = system (auto notes). Append-only from application code.
CREATE TABLE IF NOT EXISTS alert_incident_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES alert_incidents(id) ON DELETE CASCADE,
  author_employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  is_system boolean NOT NULL DEFAULT false,
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_alert_incident_notes_incident ON alert_incident_notes (incident_id, created_at);

INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
VALUES (
  'alert_ticket_automation',
  '{"enabled": false, "minSeverity": "critical", "dedupeHours": 24}'::jsonb,
  'alerts',
  'Alert incident automation (internal only): enabled flag, minimum severity (critical|high|medium|warning|low) and the window in hours within which repeats of the same device+category join the open incident.'
)
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES
  ('view.alert_incidents.enable', 'alert_incidents', 'view', 'View alert incidents', true),
  ('manage.alert_incidents.enable', 'alert_incidents', 'manage', 'Acknowledge/assign/resolve/note alert incidents and change alert incident automation settings', true)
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
     WHERE permission_key IN ('view.alert_incidents.enable', 'manage.alert_incidents.enable')
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;

  IF executive_role_id IS NOT NULL THEN
    INSERT INTO role_permissions (role_id, permission_id, is_granted)
    SELECT executive_role_id, id, true FROM permissions
     WHERE permission_key IN ('view.alert_incidents.enable', 'manage.alert_incidents.enable')
    ON CONFLICT (role_id, permission_id) DO UPDATE SET is_granted = true;
  END IF;
END $$;
