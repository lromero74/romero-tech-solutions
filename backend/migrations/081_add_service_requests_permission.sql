-- Migration 081: add.service_requests.enable permission
-- Purpose: Gate POST /api/admin/service-requests (employee creates a service request on
--   behalf of a client). The admin router only requires access.admin_routes.enable, so the
--   create route had no fine-grained permission. Granted to admin, executive, manager and
--   technician roles (executive also needs the explicit grant: backend checks read
--   role_permissions directly).
-- Companion code: backend/routes/admin/serviceRequests/lifecycle.js (requirePermission on the
--   POST route), src/components/admin/AdminServiceRequests.tsx ("Add Service Request" button),
--   src/components/admin/AdminServiceRequests_Modals/AddServiceRequestModal.tsx.
-- Idempotent: ON CONFLICT DO NOTHING; roles that do not exist are skipped.
-- Created: 2026-12-05

INSERT INTO permissions (permission_key, resource_type, action_type, description, is_active)
VALUES ('add.service_requests.enable', 'service_requests', 'add', 'Create service requests on behalf of clients', true)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id, is_granted)
SELECT r.id, p.id, true
FROM roles r
CROSS JOIN permissions p
WHERE r.name IN ('admin', 'executive', 'technician', 'manager')
  AND p.permission_key = 'add.service_requests.enable'
ON CONFLICT (role_id, permission_id) DO NOTHING;
