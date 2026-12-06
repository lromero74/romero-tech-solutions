-- Migration 084: manual add/edit/delete of service request time entries (+ append-only audit) and its permission
-- Purpose: technicians forget to Start/Stop the timer; billing (engagementPricing.getTimeEntries) reads
--   service_request_time_entries.start_time/end_time, so a corrected entry is priced exactly like a recorded one.
--   Manual rows are flagged (is_manual) with the required reason, the acting employee and a timestamp.
--   Every add/edit/delete is also written to time_entry_audit (append-only: before/after jsonb, reason, employee).
--   time_entry_audit.time_entry_id has no FK on purpose: the row must survive deletion of the entry.
--   created_by_user_id stays NULL for manual rows (it references users, not employees).
--   Permission modify.service_request_time_entries.enable is granted to roles 'executive' and 'technician'
--   (backend checks read role_permissions directly, so the explicit grant is required).
-- Companion code: backend/routes/admin/serviceRequests/timeEntries.js,
--   src/components/admin/AdminServiceRequests_Modals/TimeEntriesPanel.tsx.
-- Idempotent: IF NOT EXISTS, ON CONFLICT DO NOTHING; missing roles are skipped.
-- Created: 2026-12-05

ALTER TABLE service_request_time_entries ADD COLUMN IF NOT EXISTS is_manual boolean NOT NULL DEFAULT false;
ALTER TABLE service_request_time_entries ADD COLUMN IF NOT EXISTS manual_reason text NULL;
ALTER TABLE service_request_time_entries ADD COLUMN IF NOT EXISTS manual_by_employee_id uuid NULL REFERENCES employees(id);
ALTER TABLE service_request_time_entries ADD COLUMN IF NOT EXISTS manual_at timestamptz NULL;

CREATE TABLE IF NOT EXISTS time_entry_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_request_id uuid NOT NULL,
  time_entry_id uuid,
  action text NOT NULL CHECK (action IN ('add', 'edit', 'delete')),
  before jsonb,
  after jsonb,
  reason text NOT NULL,
  employee_id uuid NOT NULL REFERENCES employees(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_time_entry_audit_request ON time_entry_audit (service_request_id, created_at);

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES ('modify.service_request_time_entries.enable', 'service_requests', 'modify', 'Manually add, edit and delete time entries on a service request before invoicing', true)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('executive', 'technician')
  AND p.permission_key = 'modify.service_request_time_entries.enable'
ON CONFLICT (role_id, permission_id) DO NOTHING;
