// Tests for the Stage 1 health-check alert hookup added to
// alertEscalationService.js — pure decision functions get unit tests, the
// processHealthCheckResult shape gets source-lint guards (DB/network paths
// are integration-only and not covered by the in-tree test suite).
//
// See docs/PRPs/STAGE1_HEALTH_CHECKS.md.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  shouldFireHealthCheckAlert, healthCheckLabel, findOpenHealthCheckAlert,
  resolveClearedHealthCheckAlerts, STAGE1_HEALTH_CHECK_TYPES,
} from './alertEscalationService.js';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, 'alertEscalationService.js'), 'utf8');

// ----- shouldFireHealthCheckAlert: severity gate -----

test('shouldFireHealthCheckAlert: info does not fire', () => {
  assert.equal(shouldFireHealthCheckAlert('info'), false);
});
test('shouldFireHealthCheckAlert: warning fires', () => {
  assert.equal(shouldFireHealthCheckAlert('warning'), true);
});
test('shouldFireHealthCheckAlert: critical fires', () => {
  assert.equal(shouldFireHealthCheckAlert('critical'), true);
});
test('shouldFireHealthCheckAlert: unknown severity does not fire', () => {
  // Defensive default — unknown severity must not mass-fire.
  assert.equal(shouldFireHealthCheckAlert('catastrophic'), false);
  assert.equal(shouldFireHealthCheckAlert(''), false);
  assert.equal(shouldFireHealthCheckAlert(null), false);
  assert.equal(shouldFireHealthCheckAlert(undefined), false);
});

// ----- healthCheckLabel: friendly text mapping -----

test('healthCheckLabel: known check types use the curated label', () => {
  assert.equal(healthCheckLabel('reboot_pending'), 'Reboot pending');
  assert.equal(healthCheckLabel('time_drift'), 'System clock drift');
  assert.equal(healthCheckLabel('crashdumps'), 'Crash dumps detected');
  assert.equal(healthCheckLabel('top_processes'), 'Top resource consumers');
  assert.equal(healthCheckLabel('listening_ports'), 'Listening ports changed');
  assert.equal(healthCheckLabel('update_history_failures'), 'OS update failure');
  assert.equal(healthCheckLabel('domain_status'), 'Domain join status');
  assert.equal(healthCheckLabel('mapped_drives'), 'Mapped drive issue');
});

test('healthCheckLabel: unknown check_type humanizes snake_case', () => {
  assert.equal(healthCheckLabel('future_stage_2_check'), 'Future Stage 2 Check');
  assert.equal(healthCheckLabel('battery_health'), 'Battery Health');
});

test('healthCheckLabel: empty/null falls back gracefully', () => {
  // Empty/null go through the humanize path which title-cases word boundaries,
  // so the fallback default 'Health check' renders as 'Health Check'.
  assert.equal(healthCheckLabel(''), 'Health Check');
  assert.equal(healthCheckLabel(null), 'Health Check');
  assert.equal(healthCheckLabel(undefined), 'Health Check');
});

// ----- Source-lint: processHealthCheckResult shape -----

test('processHealthCheckResult exists on the prototype', () => {
  assert.ok(/AlertEscalationService\.prototype\.processHealthCheckResult\s*=/.test(SRC),
    'must attach processHealthCheckResult to AlertEscalationService prototype');
});

test('dedupe query scopes to health_check, check_type, severity and unresolved alerts', () => {
  assert.ok(/HEALTH_CHECK_DEDUPE_HOURS\s*=\s*4/.test(SRC),
    'anomaly types keep the 4 hour dedupe window');
  const start = SRC.indexOf('export async function findOpenHealthCheckAlert');
  const block = SRC.slice(start, start + 1200);
  assert.ok(/alert_type = 'health_check'/.test(block),
    'dedupe must scope to alert_type=health_check (avoid matching CPU/disk alerts)');
  assert.ok(/indicators_triggered ->> 'check_type'/.test(block),
    'dedupe must filter by check_type from JSONB (the discriminator)');
  assert.ok(/resolved_at IS NULL/.test(block),
    'dedupe must skip resolved alerts — resolved → safe to refire on new occurrence');
  assert.ok(/severity = \$2/.test(block), 'dedupe must match the same severity');
});

// ----- Dedupe: open alert is open regardless of age (Stage-1), window only for anomaly types -----

function fakeRun(rows = []) {
  const calls = [];
  const run = async (sql, params) => { calls.push({ sql, params }); return { rows }; };
  return { run, calls };
}

test('findOpenHealthCheckAlert: Stage-1 check types pass a NULL window (any age dedupes)', async () => {
  for (const ct of ['reboot_pending', 'scheduled_tasks']) {
    const { run, calls } = fakeRun([{ id: 7 }]);
    const res = await findOpenHealthCheckAlert(run, { agent_device_id: 'a1', severity: 'warning', check_type: ct });
    assert.deepEqual(res.rows, [{ id: 7 }]);
    assert.deepEqual(calls[0].params, ['a1', 'warning', ct, null]);
    assert.match(calls[0].sql, /\$4::text IS NULL OR triggered_at >=/);
    assert.match(calls[0].sql, /resolved_at IS NULL/);
  }
});

test('findOpenHealthCheckAlert: anomaly types keep the 4 hour window', async () => {
  for (const ct of ['metric_anomaly_cpu', 'stat_anomaly_memory', 'stat_trend_disk']) {
    const { run, calls } = fakeRun();
    await findOpenHealthCheckAlert(run, { agent_device_id: 'a1', severity: 'critical', check_type: ct });
    assert.deepEqual(calls[0].params, ['a1', 'critical', ct, '4']);
  }
});

test('findOpenHealthCheckAlert: severity is a bound parameter so a different severity does not dedupe', async () => {
  const { run, calls } = fakeRun();
  await findOpenHealthCheckAlert(run, { agent_device_id: 'a1', severity: 'critical', check_type: 'reboot_pending' });
  assert.equal(calls[0].params[1], 'critical');
  assert.match(calls[0].sql, /AND severity = \$2/);
});

test('STAGE1_HEALTH_CHECK_TYPES excludes anomaly types and is the route validation set', () => {
  assert.ok(STAGE1_HEALTH_CHECK_TYPES.has('reboot_pending'));
  assert.ok(!STAGE1_HEALTH_CHECK_TYPES.has('metric_anomaly_cpu'));
  assert.ok(!STAGE1_HEALTH_CHECK_TYPES.has('stat_anomaly_cpu'));
  const route = readFileSync(join(here, '..', 'routes', 'agents', 'monitoring.js'), 'utf8');
  assert.ok(/VALID_CHECK_TYPES = STAGE1_HEALTH_CHECK_TYPES/.test(route));
});

test('processHealthCheckResult dedupes through findOpenHealthCheckAlert (no inline window)', () => {
  assert.ok(/await findOpenHealthCheckAlert\(query,/.test(SRC));
  assert.ok(!/deduped within window/.test(SRC));
});

// ----- Auto-clear -----

test('resolveClearedHealthCheckAlerts: SQL scoping and parameters', async () => {
  const { run, calls } = fakeRun([{ id: 5 }, { id: 9 }]);
  const ids = await resolveClearedHealthCheckAlerts(
    { agent_device_id: 'agent-1', check_type: 'reboot_pending', severity: 'info' }, run);
  assert.deepEqual(ids, [5, 9]);
  assert.equal(calls.length, 1);
  const { sql, params } = calls[0];
  assert.match(sql, /^\s*UPDATE alert_history/);
  assert.match(sql, /agent_id = \$1/);
  assert.match(sql, /alert_type = 'health_check'/);
  assert.match(sql, /indicators_triggered ->> 'check_type'\) = \$2/);
  assert.match(sql, /severity <> \$3/);
  assert.match(sql, /resolved_at IS NULL/);
  assert.match(sql, /resolved_at = now\(\)/);
  assert.match(sql, /updated_at = now\(\)/);
  assert.match(sql, /notes = COALESCE\(notes \|\| E'\\n', ''\) \|\| \$4/);
  assert.ok(!/resolved_by/.test(sql), 'resolved_by stays NULL for auto-resolves');
  assert.deepEqual(params, ['agent-1', 'reboot_pending', 'info', 'Auto-resolved: check returned to info']);
});

test('resolveClearedHealthCheckAlerts: current severity is passed so same-severity alerts are excluded', async () => {
  const { run, calls } = fakeRun();
  await resolveClearedHealthCheckAlerts({ agent_device_id: 'a', check_type: 'time_drift', severity: 'warning' }, run);
  assert.equal(calls[0].params[2], 'warning');
  assert.match(calls[0].params[3], /returned to warning/);
});

test('resolveClearedHealthCheckAlerts sends no notifications (no routeAlert in its body)', () => {
  const start = SRC.indexOf('export async function resolveClearedHealthCheckAlerts');
  const body = SRC.slice(start, SRC.indexOf('\n}\n', start));
  assert.ok(!/routeAlert|emailService|twilio|websocket/i.test(body));
});

test('insert hooks the existing alert_history pipeline', () => {
  assert.ok(/INSERT INTO alert_history/.test(SRC),
    'must INSERT INTO alert_history (existing pipeline is keyed on this table)');
  assert.ok(/alertNotificationService\.routeAlert/.test(SRC),
    'must call alertNotificationService.routeAlert(...) for actual delivery');
});

test('insert references the seeded alert_configurations row via _getHealthCheckConfigId', () => {
  assert.ok(/_getHealthCheckConfigId/.test(SRC),
    'must look up alert_config_id via _getHealthCheckConfigId — null config_id silently breaks client notifications');
  assert.ok(/alert_type = 'health_check' AND alert_name = 'Stage 1 Health Check'/.test(SRC),
    'config lookup must match the migration-seeded alert_name exactly');
});

test('routeAlert is called fire-and-forget (errors logged, not thrown)', () => {
  assert.ok(/routeAlert\([^)]+\)\.catch\(/.test(SRC),
    'routeAlert call must be wrapped in .catch — notification failure must not block check-result writes');
});

test('skips silently for severity below threshold', () => {
  assert.ok(/shouldFireHealthCheckAlert\(severity\)/.test(SRC),
    'processHealthCheckResult must early-return via shouldFireHealthCheckAlert');
});

// REGRESSION (2026-07-04): the insert uses alert_type='health_check', but the
// alert_history_alert_type_check constraint only permitted the technical-
// indicator types — every health-check alert insert failed with a check-
// constraint violation. 20260428 added 'health_check' to the
// alert_CONFIGURATIONS constraint but overlooked alert_HISTORY. This pins the
// code's inserted alert_type to a migration that widens the alert_history
// constraint, so the two can't silently drift apart again.
test('alert_type inserted into alert_history is covered by an alert_history constraint migration', () => {
  assert.ok(/alert_type/.test(SRC) && /'health_check'/.test(SRC),
    'processHealthCheckResult must insert alert_type=\'health_check\'');

  const migDir = join(here, '..', 'migrations');
  const constraintMigs = readdirSync(migDir)
    .filter(f => f.endsWith('.sql'))
    .map(f => readFileSync(join(migDir, f), 'utf8'))
    .filter(sql => /ADD CONSTRAINT alert_history_alert_type_check/.test(sql));
  assert.ok(constraintMigs.length > 0,
    'expected at least one migration that (re)defines alert_history_alert_type_check');
  const latestAllows = constraintMigs.some(sql => /alert_history_alert_type_check[\s\S]*'health_check'/.test(sql));
  assert.ok(latestAllows,
    "a migration must add 'health_check' to alert_history_alert_type_check (see 20260704_alert_history_allow_health_check.sql)");
});

// REGRESSION (2026-07-05): SECOND stacked mismatch behind the alert_type one.
// Health-check alerts insert severity in {info,warning,critical} (only
// warning/critical actually fire), but alert_history_severity_check only
// permitted {low,medium,high,critical}. Postgres reports the first failing
// constraint, so this stayed hidden until alert_type was widened. Pins the
// health-check severity domain to a migration that widens the severity check.
test("alert_history severity constraint covers the health-check 'warning' severity", () => {
  const migDir = join(here, '..', 'migrations');
  const sevMigs = readdirSync(migDir)
    .filter(f => f.endsWith('.sql'))
    .map(f => readFileSync(join(migDir, f), 'utf8'))
    .filter(sql => /ADD CONSTRAINT alert_history_severity_check/.test(sql));
  assert.ok(sevMigs.length > 0,
    'expected a migration that (re)defines alert_history_severity_check');
  assert.ok(sevMigs.some(sql => /alert_history_severity_check[\s\S]*'warning'/.test(sql)),
    "a migration must add 'warning' to alert_history_severity_check (see 20260705_alert_history_allow_health_check_severities.sql)");
});
