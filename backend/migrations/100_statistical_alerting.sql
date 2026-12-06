-- 100_statistical_alerting.sql
-- Statistical alerting (robust z / seasonal baselines / regression trend) replaces the
-- stock-market-oscillator alert configs. The oscillators stay as chart indicators only.
--   (a) agent_metric_seasonal_baselines: per device+metric 28-day median/MAD per Pacific
--       hour-of-week bucket (0..167) plus a global bucket (-1). Nightly recompute:
--       statAlertingService.recomputeSeasonalBaselines (hooked from agentMonitoringService).
--   (b) the five oscillator alert_configurations types are DISABLED (rows are kept, not deleted).
--   (c) system_settings 'statistical_alerting' (master switch + sigma thresholds); the switch is
--       edited through the existing manage.alert_rules.enable permission added in 099.
--   (d) an INTERNAL alert_configurations row (client_visible = false) that the statistical alerts
--       attach to. The shared 'Stage 1 Health Check' row is client_visible = true, so reusing it
--       would leak these alerts to client subscribers.
-- Idempotent. Companion code: backend/services/statAlerting.js, statAlertingService.js,
-- alertRuleSettings.js, routes/admin/alertRules.js, routes/agents/registration.js,
-- src/components/admin/AlertRuleSwitches.tsx.
--
-- ROLLBACK:
--   UPDATE alert_configurations SET enabled = true
--     WHERE alert_type IN ('low_utilization','high_utilization','rising_trend','declining_trend','volatility_spike');
--   DELETE FROM alert_configurations WHERE alert_name = 'Statistical Alert (internal)';
--   DELETE FROM system_settings WHERE setting_key = 'statistical_alerting';
--   DROP TABLE IF EXISTS agent_metric_seasonal_baselines;

BEGIN;

CREATE TABLE IF NOT EXISTS agent_metric_seasonal_baselines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_device_id UUID NOT NULL REFERENCES agent_devices(id) ON DELETE CASCADE,
  metric_type VARCHAR(50) NOT NULL,
  bucket SMALLINT NOT NULL,                 -- 0..167 Pacific hour-of-week (Sun 00:00 = 0); -1 = global
  median NUMERIC(20, 4) NOT NULL,
  mad NUMERIC(20, 4) NOT NULL,              -- already scaled by 1.4826
  sample_count INT NOT NULL,
  window_days INT NOT NULL DEFAULT 28,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agent_metric_seasonal_baselines_unique UNIQUE (agent_device_id, metric_type, bucket),
  CONSTRAINT agent_metric_seasonal_baselines_bucket_check CHECK (bucket BETWEEN -1 AND 167)
);

UPDATE alert_configurations
   SET enabled = false
 WHERE alert_type IN ('low_utilization', 'high_utilization', 'rising_trend', 'declining_trend', 'volatility_spike')
   AND enabled = true;

INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
VALUES (
  'statistical_alerting',
  '{"enabled": true, "sigmaWarn": 3, "sigmaCritical": 4, "sustainedMinutes": 15, "clientVisible": false}'::jsonb,
  'alerts',
  'Statistical alerting: enabled switch, sigmaWarn/sigmaCritical robust-z thresholds, sustainedMinutes. Alerts are internal only.'
)
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO alert_configurations (
  alert_name, alert_type, enabled, min_indicator_count, require_extreme_for_single,
  notify_email, notify_dashboard, notify_websocket, client_visible
) VALUES (
  'Statistical Alert (internal)', 'health_check', true, 1, false,
  false, true, true, false
)
ON CONFLICT (alert_name) DO NOTHING;

COMMIT;
