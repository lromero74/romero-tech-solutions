// Alert History stats shape regression (2026-12-06): the page reads
// total/active/acknowledged/resolved/by_severity but the service returned raw
// SQL keys (strings), so every tile was blank.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { alertHistoryService, buildAlertStats } from './alertHistoryService.js';

const RAW = {
  total_alerts: '10', critical_count: '1', high_count: '2', medium_count: '3', low_count: '4',
  acknowledged_count: '5', resolved_count: '3', active_only_count: '4', acknowledged_only_count: '3',
  avg_acknowledge_time_seconds: '12.5', avg_resolution_time_seconds: null,
};

test('strings become numbers; page shape present', () => {
  const s = buildAlertStats(RAW);
  assert.equal(s.total, 10);
  assert.equal(s.active, 4);
  assert.equal(s.acknowledged, 3);
  assert.equal(s.resolved, 3);
  assert.deepEqual(s.by_severity, { low: 4, medium: 3, high: 2, critical: 1 });
  assert.equal(typeof s.total, 'number');
});

test('active + acknowledged + resolved == total', () => {
  const s = buildAlertStats(RAW);
  assert.equal(s.active + s.acknowledged + s.resolved, s.total);
});

test('legacy keys kept as numbers; null avgs stay null', () => {
  const s = buildAlertStats(RAW);
  assert.equal(s.total_alerts, 10);
  assert.equal(s.critical_count, 1);
  assert.equal(s.acknowledged_count, 5);
  assert.equal(s.resolved_count, 3);
  assert.equal(s.avg_acknowledge_time_seconds, 12.5);
  assert.equal(s.avg_resolution_time_seconds, null);
});

test('getAlertStats maps rows and keeps parameterised date filters', async () => {
  const calls = [];
  const q = async (sql, params) => { calls.push({ sql, params }); return { rows: [RAW] }; };
  const s = await alertHistoryService.getAlertStats('2026-01-01', '2026-02-01', { query: q });
  assert.equal(s.total, 10);
  assert.deepEqual(calls[0].params, ['2026-01-01', '2026-02-01']);
  assert.match(calls[0].sql, /triggered_at >= \$1 AND triggered_at <= \$2/);
  assert.match(calls[0].sql, /acknowledged_at IS NULL AND resolved_at IS NULL THEN 1 END\) as active_only_count/);
  assert.match(calls[0].sql, /acknowledged_at IS NOT NULL AND resolved_at IS NULL THEN 1 END\) as acknowledged_only_count/);
});

test('source: SQL selects the new count columns', () => {
  const src = readFileSync(new URL('./alertHistoryService.js', import.meta.url), 'utf8');
  assert.ok(src.includes('as active_only_count'));
  assert.ok(src.includes('as acknowledged_only_count'));
});
