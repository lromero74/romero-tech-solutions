import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateDeviation, evaluateTrend } from '../services/statAlerting.js';
import { evaluateBackupMetric, evaluateCertPayload } from '../services/backupCertAlerts.js';
import {
  describeAlert, msgText, renderMsg, CATALOG, HEALTH_CHECK_LABELS, alertSmsLine, formatDuration,
} from './alertPresentation.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const T0 = '2026-12-06T09:30:00Z'; // 2h30m before NOW
const opts = { now: NOW };
const text = (m, lang = 'en') => msgText(m, lang);
const factVal = (d, id, lang = 'en') => { const f = d.facts.find((x) => x.id === id); return f ? text(f.value, lang) : undefined; };

// ---- fixtures built from the code that produces each payload ----------------------------------

const confluence = (over = {}) => ({
  id: 1, alert_type: 'high_utilization', severity: 'high', metric_type: 'cpu', metric_value: '91.26',
  indicator_count: 3, agent_name: 'FRONT-DESK-PC', alert_name: 'CPU – High Utilization Alert',
  alert_description: 'HIGH alert: high utilization detected with 3 indicator(s) in confluence (RSI, Stochastic, WilliamsR)',
  contributing_indicators: { RSI: { value: 82.1, signal: 'high_extreme', isExtreme: true }, Stochastic: { value: 91, signal: 'high', isExtreme: false } },
  triggered_at: T0, ...over,
});

const healthRow = (check_type, payload, over = {}) => ({
  id: 2, alert_type: 'health_check', metric_type: 'health_check', severity: 'warning', agent_name: 'SRV-01',
  alert_title: `x — warning`, alert_description: 'something. Device: SRV-01.', indicator_count: 1,
  indicators_triggered: { check_type, payload, business_id: 'b1' }, triggered_at: T0, ...over,
});

const anomalyEv = evaluateDeviation('cpu_percent', 88, { median: 22, mad: 4, sample_count: 5000, source: 'seasonal' });
const anomalyHard = evaluateDeviation('disk_percent', 96, { median: 60, mad: 2, sample_count: 5000 });
const trendSeries = Array.from({ length: 288 }, (_, i) => ({ t: Date.parse('2026-12-05T12:00:00Z') + i * 300000, y: 70 + i * 0.05 }));
const trendEv = evaluateTrend('disk_percent', trendSeries, {});
const trendMem = evaluateTrend('memory_percent', trendSeries.map((p) => ({ ...p, y: p.y - 8 })), {});
const backup = evaluateBackupMetric({ backups_with_issues: 2, backups_detected: 5, backup_data: [{ name: 'Nightly', status: 'failed' }, { name: 'Docs', error_message: 'x' }, { name: 'Ok', status: 'ok' }] });
const certs = evaluateCertPayload({ certs: [
  { subject: 'CN=mail.example.com', issuer: 'CN=R3', not_after: '2026-12-11T12:00:00Z', serial_number: 's1' },
  { subject: 'CN=old.example.com', not_after: '2026-11-26T12:00:00Z', serial_number: 's2' },
] }, new Date(NOW));

test('fixtures actually fire (guard against vacuous tests)', () => {
  assert.equal(anomalyEv.fire, true); assert.equal(anomalyHard.fire, true);
  assert.equal(trendEv.fire, true); assert.equal(backup.severity, 'warning'); assert.equal(certs.length, 2);
});

// ---- (a) confluence ---------------------------------------------------------------------------

test('confluence high utilization: plain language, jargon in technical only', () => {
  const d = describeAlert(confluence(), opts);
  assert.equal(d.kind, 'confluence');
  assert.equal(text(d.title), 'High CPU usage');
  assert.equal(text(d.summary), 'CPU on FRONT-DESK-PC is running higher than it should.');
  assert.equal(factVal(d, 'now'), '91.3%');
  assert.equal(factVal(d, 'pattern'), 'Sustained high use');
  assert.equal(d.facts.find((f) => f.id === 'signals').staffOnly, true);
  assert.deepEqual(d.bar, { value: 91.26, limit: 100, unit: '%', tone: 'warn' });
  assert.equal(d.severity, 'high'); assert.equal(d.tone, 'high');
  assert.ok(d.technical.some((t) => t.label === 'RSI' && t.value.includes('high_extreme')));
  assert.equal(text(d.status.text), 'Open for 2 h 30 min');
  assert.equal(d.row.now, '91.3%');
  const all = JSON.stringify([d.title, d.summary, d.facts.filter((f) => !f.staffOnly)]);
  assert.ok(!/RSI|Stochastic|Williams/i.test(all));
});

for (const [type, title, pattern] of [
  ['low_utilization', 'Unusually low Memory usage', 'Unusually low use'],
  ['rising_trend', 'Memory usage is climbing', 'Climbing'],
  ['declining_trend', 'Memory usage is dropping', 'Dropping'],
  ['volatility_spike', 'Memory usage is swinging widely', 'Swinging widely'],
]) {
  test(`confluence ${type}`, () => {
    const d = describeAlert(confluence({ alert_type: type, metric_type: 'memory', severity: 'low' }), opts);
    assert.equal(text(d.title), title);
    assert.equal(factVal(d, 'pattern'), pattern);
    assert.equal(d.tone, 'info');
  });
}

test('confluence enhanced indicators are normalized for navigation; JSON string payload accepted', () => {
  const ind = { 'cpu-rsi': { indicator: 'RSI', resource: 'cpu', signal: 'overbought', value: '82', threshold: '>70', resource_value: 91.5, timestamp: T0, clickable: true, agent_id: 'ag-1' } };
  for (const payload of [ind, JSON.stringify(ind)]) {
    const d = describeAlert(confluence({ contributing_indicators: payload, metric_value: undefined }), opts);
    assert.equal(d.indicators.length, 1);
    assert.equal(d.indicators[0].agentId, 'ag-1');
    assert.equal(d.indicators[0].clickable, true);
    assert.equal(factVal(d, 'now'), '91.5%');
  }
});

test('Spanish rendering of confluence alert', () => {
  const d = describeAlert(confluence({ metric_type: 'memory' }), opts);
  assert.equal(text(d.title, 'es'), 'Uso alto de Memoria');
  assert.equal(text(d.status.text, 'es'), 'Abierta desde hace 2 h 30 min');
});

// ---- (b) health_check -------------------------------------------------------------------------

test('health check with known label: reboot_pending / time_drift', () => {
  const d = describeAlert(healthRow('reboot_pending', { pending: true }), opts);
  assert.equal(d.kind, 'health_check');
  assert.equal(text(d.title), 'Reboot pending');
  assert.equal(text(d.summary), 'SRV-01 needs a restart to finish applying updates or changes.');
  assert.equal(text(d.title, 'es'), 'Reinicio pendiente');
  const t = describeAlert(healthRow('time_drift', { drift_seconds: 93.4 }), opts);
  assert.equal(factVal(t, 'drift'), '93.4 s');
  assert.equal(t.icon, 'clock');
});

test('health check unknown future type is humanized, never throws', () => {
  const d = describeAlert(healthRow('disk_smart_failing', { x: 1 }), opts);
  assert.equal(text(d.title), 'Disk Smart Failing');
  assert.equal(text(d.summary), 'SRV-01 reported a problem: Disk Smart Failing.');
  assert.equal(d.technical[0].label, 'x');
});

test('every HEALTH_CHECK_LABELS entry has a catalog title matching its label', () => {
  for (const [k, v] of Object.entries(HEALTH_CHECK_LABELS)) {
    assert.equal(CATALOG[`alerts.detail.check.${k}`].en, v);
    assert.ok(CATALOG[`alerts.detail.sum.${k}`], k);
  }
});

test('HEALTH_CHECK_LABELS parity with alertEscalationService (non-stat, non-backup entries)', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../services/alertEscalationService.js'), 'utf8');
  const block = src.match(/const HEALTH_CHECK_LABELS = Object\.freeze\(\{([\s\S]*?)\}\);/)[1];
  const theirs = Object.fromEntries([...block.matchAll(/^\s*(\w+):\s*'([^']*)'/gm)].map((m) => [m[1], m[2]]));
  for (const [k, v] of Object.entries(HEALTH_CHECK_LABELS)) assert.equal(theirs[k], v, k);
});

// ---- (c) statistical --------------------------------------------------------------------------

test('stat anomaly: facts, bar, z-score staff-only', () => {
  const row = healthRow('stat_anomaly_cpu_percent', { ...anomalyEv.details, reason: anomalyEv.reason });
  const d = describeAlert(row, opts);
  assert.equal(d.kind, 'stat_anomaly');
  assert.equal(text(d.title), 'Unusual CPU usage');
  assert.equal(text(d.summary), 'CPU on SRV-01 is much higher than it usually is at this time.');
  assert.equal(factVal(d, 'now'), '88%');
  assert.equal(factVal(d, 'usual'), '22%');
  assert.equal(factVal(d, 'limit'), '95%');
  assert.match(factVal(d, 'deviation'), /typical swings above normal/);
  assert.equal(d.facts.find((f) => f.id === 'deviation').staffOnly, true);
  assert.deepEqual(d.bar, { value: 88, limit: 95, unit: '%', tone: 'warn' });
  assert.ok(d.technical.some((t) => t.label === 'z'));
  assert.equal(d.row.limit, '95%');
});

test('stat anomaly at the hard limit says so', () => {
  const d = describeAlert(healthRow('stat_anomaly_disk_percent', anomalyHard.details, { severity: 'critical' }), opts);
  assert.equal(text(d.summary), 'Disk on SRV-01 has reached its critical limit.');
  assert.equal(d.facts.find((f) => f.id === 'now').tone, 'bad');
  assert.equal(d.tone, 'critical');
});

test('stat trend disk: ETA in summary and facts', () => {
  const d = describeAlert(healthRow('stat_trend_disk_percent', { ...trendEv.details, reason: trendEv.reason }), opts);
  assert.equal(d.kind, 'stat_trend');
  assert.equal(text(d.title), 'Disk is filling up');
  assert.match(text(d.summary), /^Disk space on SRV-01 is being used up steadily and could be full in about \d+ days?\.$/);
  assert.match(factVal(d, 'trend'), /^\+[\d.]+ points per day$/);
  assert.equal(factVal(d, 'limit'), '95%');
  assert.match(factVal(d, 'eta'), /^in about \d+ days?$/);
  assert.equal(d.bar.limit, 95);
  assert.ok(d.technical.some((t) => t.label === 'r2'));
});

test('stat trend memory + ETA <= 0 + missing ETA', () => {
  assert.equal(text(describeAlert(healthRow('stat_trend_memory_percent', trendMem.details), opts).title), 'Memory usage is climbing');
  const now = describeAlert(healthRow('stat_trend_memory_percent', { current: 96, target: 95, slopePerDay: 2, etaDays: 0 }), opts);
  assert.equal(text(now.summary), 'Memory use on SRV-01 keeps rising and is already at its limit.');
  assert.equal(factVal(now, 'eta'), 'already there');
  const none = describeAlert(healthRow('stat_trend_memory_percent', { current: 80, target: 95, slopePerDay: 2, etaDays: null }), opts);
  assert.equal(text(none.summary), 'Memory use on SRV-01 keeps rising.');
  assert.equal(factVal(none, 'eta'), undefined);
  const one = describeAlert(healthRow('stat_trend_disk_percent', { current: 94, target: 95, slopePerDay: 1, etaDays: 1 }), opts);
  assert.match(text(one.summary), /about 1 day\.$/);
  assert.equal(text(describeAlert(healthRow('stat_trend_cpu_percent', {}), opts).title), 'CPU is trending toward its limit');
});

// ---- (d) legacy metric_anomaly ----------------------------------------------------------------

test('legacy metric_anomaly payload', () => {
  const p = { metric_type: 'memory_percent', value: 93, baseline_mean: 41.2, baseline_stddev: 6, sustained_minutes: 15 };
  const d = describeAlert(healthRow('metric_anomaly_memory_percent', p), opts);
  assert.equal(d.kind, 'metric_anomaly');
  assert.equal(text(d.title), 'Unusual Memory usage');
  assert.equal(factVal(d, 'now'), '93%');
  assert.equal(factVal(d, 'usual'), '41.2%');
  assert.equal(factVal(d, 'lasting'), '15 min');
  assert.equal(d.facts.find((f) => f.id === 'deviation'), undefined);
});

// ---- (e) backup / certificate -----------------------------------------------------------------

test('backup alert', () => {
  const d = describeAlert(healthRow('backup_issues', backup.payload), opts);
  assert.equal(d.kind, 'backup');
  assert.equal(text(d.title), 'Backup problems');
  assert.equal(text(d.summary), '2 backup jobs on SRV-01 reported problems.');
  assert.equal(factVal(d, 'issues'), '2');
  assert.equal(factVal(d, 'checked'), '5');
  assert.equal(factVal(d, 'affected'), 'Nightly, Docs');
  assert.deepEqual(d.bar, { value: 2, limit: 5, unit: 'jobs', tone: 'bad' });
  const one = describeAlert(healthRow('backup_issues', { backups_with_issues: 1, backups_detected: 0, names: [] }), opts);
  assert.equal(text(one.summary), 'A backup job on SRV-01 reported problems.');
  assert.equal(one.bar, null);
});

test('certificate expiring and expired', () => {
  const [old, soon] = certs; // sorted most urgent first
  const a = describeAlert(healthRow(soon.check_type, soon.payload, { severity: soon.severity }), opts);
  assert.equal(text(a.title), 'Certificate expires soon');
  assert.equal(text(a.summary), 'A certificate on SRV-01 expires in 5 days.');
  assert.equal(factVal(a, 'certificate'), 'CN=mail.example.com');
  assert.equal(factVal(a, 'expires'), '2026-12-11');
  assert.equal(factVal(a, 'timeLeft'), '5 days');
  const b = describeAlert(healthRow(old.check_type, old.payload, { severity: old.severity }), opts);
  assert.equal(text(b.title), 'Certificate has expired');
  assert.equal(text(b.summary), 'A certificate on SRV-01 expired 10 days ago.');
  assert.equal(factVal(b, 'timeLeft'), 'Expired');
  assert.equal(text(b.summary, 'es'), 'Un certificado en SRV-01 venció hace 10 días.');
});

// ---- (f) agent rule alerts (device page) ------------------------------------------------------

test('agent rule alert (agent_alert_history shape)', () => {
  const d = describeAlert({ id: 'u', alert_type: 'cpu_high', severity: 'critical', message: 'CPU above threshold', metric_value: 97, threshold_value: 90, status: 'acknowledged', triggered_at: T0, created_at: T0, acknowledged_at: T0 }, opts);
  assert.equal(d.kind, 'agent_rule');
  assert.equal(d.icon, 'cpu');
  assert.equal(text(d.summary), 'CPU above threshold');
  assert.equal(factVal(d, 'now'), '97%'); assert.equal(factVal(d, 'limit'), '90%');
  assert.equal(d.bar.tone, 'bad');
  assert.equal(d.status.state, 'acknowledged');
});

// ---- unknown / degrade ------------------------------------------------------------------------

test('unknown shapes degrade to title + description and never throw', () => {
  const d = describeAlert({ alert_type: 'weird_thing', alert_title: 'Odd', alert_description: 'Odd happened', severity: 'purple' }, opts);
  assert.equal(d.kind, 'unknown');
  assert.equal(text(d.title), 'Odd'); assert.equal(text(d.summary), 'Odd happened');
  assert.equal(d.severity, 'unknown');
  assert.equal(text(describeAlert({ alert_type: 'weird_thing' }, opts).title), 'Weird Thing');
  for (const bad of [null, undefined, 5, 'x', [], {}, { indicators_triggered: '{not json' }, { indicators_triggered: [1, 2] },
    { alert_type: 'high_utilization', contributing_indicators: 'null' }, { triggered_at: 'garbage', severity: {} },
    healthRow('stat_anomaly_cpu_percent', null), healthRow('certificate_expiry:7d:x', 'str'), healthRow('backup_issues', undefined)]) {
    const d2 = describeAlert(bad, opts);
    assert.ok(text(d2.title).length > 0);
    assert.ok(text(d2.summary).length > 0);
    assert.ok(Array.isArray(d2.facts));
  }
});

test('XSS payloads stay inert text (never interpreted); HTML escaping is the renderer job', () => {
  const evil = '<img src=x onerror=alert(1)>{device}';
  const d = describeAlert(healthRow('reboot_pending', {}, { agent_name: evil }), opts);
  assert.equal(text(d.summary), `${evil} needs a restart to finish applying updates or changes.`);
  assert.equal(d.device, evil);
});

// ---- status / timeline / formatting -----------------------------------------------------------

test('status: acknowledged, resolved, bad dates, test alerts', () => {
  const ack = describeAlert(confluence({ acknowledged_at: '2026-12-06T10:00:00Z' }), opts);
  assert.equal(ack.status.state, 'acknowledged'); assert.equal(text(ack.status.text), 'Acknowledged, open for 2 h 30 min');
  const res = describeAlert(confluence({ acknowledged_at: '2026-12-06T10:00:00Z', resolved_at: '2026-12-06T11:00:00Z' }), opts);
  assert.equal(res.status.state, 'resolved'); assert.equal(text(res.status.text), 'Resolved after 1 h 30 min');
  assert.equal(text(describeAlert(confluence({ triggered_at: 'nope' }), opts).status.text), 'Open');
  assert.equal(text(describeAlert(confluence({ triggered_at: new Date(NOW - 5000).toISOString() }), opts).status.text), 'Open for less than a minute');
  assert.equal(describeAlert(confluence({ alert_name: '[TEST] x' }), opts).isTest, true);
  assert.equal(formatDuration(26 * 3600000 + 5 * 60000), '1 d 2 h');
});

test('timeline built only from carried data (no escalation events)', () => {
  const d = describeAlert(confluence({ acknowledged_at: '2026-12-06T10:00:00Z', acknowledged_by: 'Dana Admin', resolved_at: '2026-12-06T11:00:00Z', resolved_by: 'Lee Tech', notes: 'Replaced fan' }), opts);
  assert.deepEqual(d.timeline.map((e) => e.id), ['detected', 'acknowledged', 'resolved', 'note']);
  assert.equal(text(d.timeline[0].detail), 'CPU was 91.3%');
  assert.equal(text(d.timeline[1].detail), 'by Dana Admin');
  assert.equal(text(d.timeline[2].detail), 'by Lee Tech');
  assert.equal(text(d.timeline[3].detail), 'Replaced fan');
  assert.equal(describeAlert(confluence({ triggered_at: null }), opts).timeline.length, 0);
});

test('renderMsg: single-pass, nested msgs, unknown lookup falls back to template', () => {
  assert.equal(renderMsg({ key: 'k', template: 'a {x} {y}', params: { x: '{y}', y: 'B' } }), 'a {y} B');
  assert.equal(renderMsg({ key: 'k', template: '{m}!', params: { m: { key: 'q', template: 'inner', params: {} } } }), 'inner!');
  assert.equal(renderMsg(null), ''); assert.equal(renderMsg('plain'), 'plain');
});

test('catalog: en/es placeholders identical, no empties', () => {
  const ph = (s) => (s.match(/\{\w+\}/g) || []).sort().join(',');
  for (const [k, v] of Object.entries(CATALOG)) {
    assert.ok(v.en.trim() && v.es.trim(), k);
    assert.equal(ph(v.en), ph(v.es), k);
  }
});

test('every message key emitted by describeAlert exists in the catalog', () => {
  const rows = [
    confluence(), confluence({ alert_type: 'volatility_spike' }),
    healthRow('stat_anomaly_cpu_percent', anomalyEv.details), healthRow('stat_trend_disk_percent', trendEv.details),
    healthRow('metric_anomaly_cpu_percent', { value: 1, baseline_mean: 1, sustained_minutes: 15 }),
    healthRow('backup_issues', backup.payload), healthRow(certs[0].check_type, certs[0].payload), healthRow(certs[1].check_type, certs[1].payload),
    healthRow('time_drift', { drift_seconds: 3 }), healthRow('weird', {}), { message: 'x', alert_type: 'cpu', metric_value: 1, threshold_value: 2 }, {},
    confluence({ acknowledged_at: T0, resolved_at: T0, acknowledged_by: 'a', resolved_by: 'b', notes: 'n' }),
  ];
  const keys = new Set();
  const walk = (v) => { if (v && typeof v === 'object') { if (v.key && v.template !== undefined) { keys.add(v.key); Object.values(v.params).forEach(walk); } else Object.values(v).forEach(walk); } };
  rows.forEach((r) => walk(describeAlert(r, opts)));
  for (const k of keys) assert.ok(CATALOG[k], `missing catalog key ${k}`);
  assert.ok(keys.size > 20);
});

test('SMS line is one short line with severity, device, headline, key number', () => {
  const l = alertSmsLine(confluence(), { now: NOW });
  assert.equal(l, 'HIGH: FRONT-DESK-PC - High CPU usage (91.3%)');
  assert.equal(alertSmsLine(confluence(), { now: NOW, lang: 'es' }), 'ALTA: FRONT-DESK-PC - Uso alto de CPU (91.3%)');
  assert.ok(alertSmsLine(confluence({ agent_name: 'x'.repeat(400) }), { now: NOW }).length <= 160);
  assert.ok(!alertSmsLine(null).includes('\n'));
});
