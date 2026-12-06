-- 101_anomaly_state_severity.sql
-- Severity escalation inside one statistical anomaly episode. Before this, alert_fired_at blocked
-- every further fire until the metric returned to normal, so an episode that fired a WARNING and
-- then worsened to CRITICAL (hard limit disk>=90 / memory>=95 / cpu>=95) never raised a critical.
--   fired_severity       highest severity already alerted in the current episode ('warning'|'critical');
--                        NULL when nothing has fired (legacy rows with alert_fired_at set are treated as warning).
--   critical_started_at  when the metric first reached critical in an unbroken run; NULL otherwise.
--                        The critical upgrade must satisfy the sustained rule on THIS clock.
-- Both reset to NULL when the metric returns to normal.
-- Idempotent. Companion code: backend/services/statAlertingService.js (nextSeverityState,
-- evaluateDeviceSample); anomalyDetectionService.js nextAnomalyState is unchanged (legacy path).
--
-- ROLLBACK:
--   ALTER TABLE agent_anomaly_state DROP COLUMN IF EXISTS fired_severity;
--   ALTER TABLE agent_anomaly_state DROP COLUMN IF EXISTS critical_started_at;

BEGIN;

ALTER TABLE agent_anomaly_state ADD COLUMN IF NOT EXISTS fired_severity VARCHAR(10);
ALTER TABLE agent_anomaly_state ADD COLUMN IF NOT EXISTS critical_started_at TIMESTAMPTZ;

COMMIT;
