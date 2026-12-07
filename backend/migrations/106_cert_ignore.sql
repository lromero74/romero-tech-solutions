-- 106_cert_ignore.sql
-- Per-device "ignore this certificate" list for the certificate_expiry health check.
--
-- Why: the Go agent computes severity on the device and reports `critical` when ANY
-- discovered certificate is expired, including long-expired Apple intermediates in the
-- macOS System.keychain. We cannot change the agent, so the backend recomputes severity
-- on upload (backend/utils/certExpiryEvaluation.js), skipping (a) a built-in Apple
-- System.keychain rule and (b) rows in this table. Ignored certs stay listed in the UI.
--
-- Key: (agent_device_id, serial_number, subject). Audit: created_by / created_at / reason.
-- Companion code: backend/utils/certExpiryEvaluation.js, backend/routes/agents/monitoring.js,
--   backend/routes/admin/certIgnores.js (gated by manage.alert_rules.enable).
-- agent_devices.id and employees.id are both UUID (see 039_alert_history.sql references).
-- Idempotent.

CREATE TABLE IF NOT EXISTS agent_cert_ignores (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_device_id  UUID NOT NULL REFERENCES agent_devices(id) ON DELETE CASCADE,
  serial_number    TEXT NOT NULL,
  subject          TEXT NOT NULL,
  reason           TEXT,
  created_by       UUID REFERENCES employees(id),
  created_at       TIMESTAMPTZ DEFAULT now(),
  UNIQUE (agent_device_id, serial_number, subject)
);

CREATE INDEX IF NOT EXISTS idx_agent_cert_ignores_device ON agent_cert_ignores (agent_device_id);
