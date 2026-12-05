-- Migration 082: per-request pricing override (+ audit history) and its permission
-- Purpose: let an authorized employee (executive or technician) override, for ONE service request, the
--   first-hour price (NULL = normal rule, 0 = waived) and/or a flat $/hr rate for all minutes
--   after the first hour, just before the invoice is generated. A reason is required.
--   service_requests.pricing_override shape:
--     {"firstHourPrice": number|null, "laterHourRate": number|null, "reason": text,
--      "setByEmployeeId": uuid, "setByName": text, "setAt": iso8601}
--   service_requests.pricing_override_history is an append-only array: every set/clear with
--   who/when/old/new/reason. No FK to users: setters live in the employees table.
--   Permission override.service_request_pricing.enable is granted to roles 'executive' and 'technician' (owner decision 2026-12-05: technician works at client sites)
--   (backend checks read role_permissions directly, so the explicit grant is required).
-- Companion code: backend/services/engagementPricing.js (computeRequestPricing reads it),
--   backend/routes/admin/serviceRequests/pricingOverride.js (PUT .../pricing-override),
--   backend/routes/admin/serviceRequests/lifecycle.js (invoice generation),
--   src/components/admin/AdminServiceRequests_Modals/CompleteRequestModal.tsx.
-- Idempotent: ADD COLUMN IF NOT EXISTS, ON CONFLICT DO NOTHING; missing roles are skipped.
-- Created: 2026-12-05

ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS pricing_override jsonb NULL;
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS pricing_override_history jsonb NOT NULL DEFAULT '[]'::jsonb;

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES ('override.service_request_pricing.enable', 'service_requests', 'override', 'Override first-hour and later-hour pricing on a single service request before invoicing', true)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('executive', 'technician')
  AND p.permission_key = 'override.service_request_pricing.enable'
ON CONFLICT (role_id, permission_id) DO NOTHING;
