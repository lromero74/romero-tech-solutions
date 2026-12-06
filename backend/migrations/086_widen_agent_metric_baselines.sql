-- 086_widen_agent_metric_baselines.sql
-- agent_metric_baselines.mean / .stddev were numeric(12,4) (max 99,999,999.9999).
-- network_rx_bytes / network_tx_bytes baselines reach ~2.4e8 (mean) and ~2e8
-- (stddev) on prod, so the nightly recomputeAllBaselines() failed with
-- "numeric field overflow" (22003). Widen to numeric(20,4).
-- Idempotent: re-running a type change to the same type is a harmless no-op.
-- Companion code: backend/services/anomalyDetectionService.js (recomputeAllBaselines
-- now logs per-metric failures and continues).
ALTER TABLE agent_metric_baselines
  ALTER COLUMN mean TYPE numeric(20,4),
  ALTER COLUMN stddev TYPE numeric(20,4);
