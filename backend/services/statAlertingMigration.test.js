// Source-lint for migration 100 (cannot be run against a real DB here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SQL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations', '100_statistical_alerting.sql'), 'utf8');

test('migration 100: seasonal table, oscillators disabled not deleted, switch seeded, internal config is client-invisible', () => {
  assert.match(SQL, /CREATE TABLE IF NOT EXISTS agent_metric_seasonal_baselines/);
  assert.match(SQL, /REFERENCES agent_devices\(id\) ON DELETE CASCADE/);
  assert.match(SQL, /UNIQUE \(agent_device_id, metric_type, bucket\)/);
  assert.match(SQL, /SET enabled = false[\s\S]*'low_utilization', 'high_utilization', 'rising_trend', 'declining_trend', 'volatility_spike'/);
  assert.doesNotMatch(SQL, /DELETE FROM alert_configurations\s+WHERE alert_type/);
  assert.match(SQL, /'statistical_alerting'[\s\S]*"enabled": true[\s\S]*"sigmaWarn": 3[\s\S]*"sigmaCritical": 4[\s\S]*"clientVisible": false/);
  assert.match(SQL, /ON CONFLICT \(setting_key\) DO NOTHING/);
  assert.match(SQL, /'Statistical Alert \(internal\)', 'health_check', true, 1, false,\s*false, true, true, false/); // client_visible = false (last column)
  assert.doesNotMatch(SQL, /INSERT INTO permissions/);
});
