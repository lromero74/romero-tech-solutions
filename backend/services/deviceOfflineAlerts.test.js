import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  offlineSeverity, evaluateOffline, formatSilence, processDeviceOfflineSweep,
  OFFLINE_CHECK_TYPE, OFFLINE_THRESHOLDS, OFFLINE_WARNING_MINUTES, OFFLINE_CRITICAL_MINUTES, MAINTENANCE_GRACE_MINUTES,
} from './deviceOfflineAlerts.js';
import { runOfflineAlertSweep } from './agentMonitoringService.js';

test('severity thresholds and boundaries', () => {
  assert.equal(OFFLINE_WARNING_MINUTES, 30);
  assert.equal(OFFLINE_CRITICAL_MINUTES, 240);
  assert.equal(offlineSeverity(29), null);
  assert.equal(offlineSeverity(29.9), null);
  assert.equal(offlineSeverity(30), 'warning');
  assert.equal(offlineSeverity(239), 'warning'); // 3h59
  assert.equal(offlineSeverity(240), 'critical');
  assert.equal(offlineSeverity(NaN), null);
  assert.equal(offlineSeverity(null), null);
});

test('laptop thresholds: warning 24h, critical 72h; others and NULL/unknown type keep 30/240', () => {
  assert.deepEqual({ ...OFFLINE_THRESHOLDS.laptop }, { warning: 1440, critical: 4320 });
  assert.equal(offlineSeverity(1439, 'laptop'), null);
  assert.equal(offlineSeverity(1440, 'laptop'), 'warning');
  assert.equal(offlineSeverity(4319, 'laptop'), 'warning');
  assert.equal(offlineSeverity(4320, 'laptop'), 'critical');
  for (const t of ['desktop', 'other', null, undefined, 'tablet']) {
    assert.equal(offlineSeverity(29, t), null);
    assert.equal(offlineSeverity(30, t), 'warning');
    assert.equal(offlineSeverity(239, t), 'warning');
    assert.equal(offlineSeverity(240, t), 'critical');
  }
  assert.equal(evaluateOffline({ device_name: 'L', device_type: 'laptop' }, 120), null);
  assert.match(evaluateOffline({ device_name: 'L', device_type: 'laptop' }, 1500).description, /L has not reported in for 1 day 1 hour/);
});

test('formatSilence is plain English', () => {
  assert.equal(formatSilence(1), '1 minute');
  assert.equal(formatSilence(45), '45 minutes');
  assert.equal(formatSilence(185), '3 hours 5 minutes');
  assert.equal(formatSilence(120), '2 hours');
  assert.equal(formatSilence(60 * 28), '1 day 4 hours');
});

test('evaluateOffline names the device and carries payload', () => {
  assert.equal(evaluateOffline({ device_name: 'Mac' }, 10), null);
  const w = evaluateOffline({ device_name: 'Client Mac', last_heartbeat: '2026-12-11T10:00:00Z' }, 45.7);
  assert.equal(w.severity, 'warning');
  assert.equal(w.check_type, OFFLINE_CHECK_TYPE);
  assert.match(w.description, /Client Mac has not reported in for 45 minutes/);
  assert.deepEqual(w.payload, { minutes_silent: 45, last_heartbeat: '2026-12-11T10:00:00.000Z' });
  assert.equal(evaluateOffline({ device_name: 'Client Mac' }, 300).severity, 'critical');
});

// Fake DB: dispatches on SQL text.
function makeDeps({ candidates = [], open = [], raised = new Set(), settings = { offlineEnabled: true } } = {}) {
  const fired = [], resolved = [], queries = [];
  return {
    fired, resolved, queries,
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (/FROM agent_devices/.test(sql)) return { rows: candidates };
      if (/SELECT DISTINCT agent_id/.test(sql)) return { rows: open.map(agent_id => ({ agent_id })) };
      if (/SELECT id FROM alert_history/.test(sql)) return { rows: raised.has(`${params[0]}:${params[2]}`) ? [{ id: 1 }] : [] };
      throw new Error('unexpected sql');
    },
    fire: async (i) => { fired.push(i); return { fired: true }; },
    resolve: async (i) => { resolved.push(i); return []; },
    getSettings: async () => settings,
  };
}
const dev = (over = {}) => ({ id: 'd1', business_id: 'b1', device_name: 'Mac', last_heartbeat: '2026-12-11T10:00:00Z', minutes_silent: 45, in_maintenance: false, ...over });

test('sweep fires a warning at 30 min and critical at 4h', async () => {
  const d = makeDeps({ candidates: [dev({ id: 'a', minutes_silent: 30 }), dev({ id: 'b', minutes_silent: 240 }), dev({ id: 'c', minutes_silent: 29 })] });
  const r = await processDeviceOfflineSweep(d);
  assert.deepEqual(d.fired.map(f => [f.agent_device_id, f.severity]), [['a', 'warning'], ['b', 'critical']]);
  assert.equal(r.fired.length, 2);
  assert.equal(d.fired[0].business_id, 'b1');
});

test('sweep SQL excludes trial/null-heartbeat/opted-out devices and passes the grace window', async () => {
  const d = makeDeps();
  await processDeviceOfflineSweep(d);
  const sql = d.queries[0].sql;
  assert.match(sql, /is_active = true AND d\.soft_delete = false/);
  assert.match(sql, /monitoring_enabled = true AND d\.alerts_enabled = true/);
  assert.match(sql, /is_trial IS NOT TRUE/);
  assert.match(sql, /last_heartbeat IS NOT NULL/);
  assert.match(sql, /run_maintenance_window/);
  assert.deepEqual(d.queries[0].params, [MAINTENANCE_GRACE_MINUTES]);
});

test('devices in or just after a maintenance window raise nothing', async () => {
  const d = makeDeps({ candidates: [dev({ in_maintenance: true, minutes_silent: 500 })] });
  await processDeviceOfflineSweep(d);
  assert.equal(d.fired.length, 0);
  assert.equal(d.resolved.length, 0);
});

test('dedupe: open alert or recent resolution (cooldown) for that severity blocks a re-fire', async () => {
  const d = makeDeps({ candidates: [dev()], raised: new Set(['d1:warning']) });
  await processDeviceOfflineSweep(d);
  assert.equal(d.fired.length, 0);
  const dq = d.queries.find(q => /SELECT id FROM alert_history/.test(q.sql));
  assert.match(dq.sql, /resolved_at IS NULL\s+OR resolved_at > NOW\(\) - make_interval\(mins => \$4::int\)/);
  assert.deepEqual(dq.params, ['d1', OFFLINE_CHECK_TYPE, 'warning', 60]);
  // escalation to critical is a different (agent, severity) and still fires
  const d2 = makeDeps({ candidates: [dev({ minutes_silent: 300 })], raised: new Set(['d1:warning']) });
  await processDeviceOfflineSweep(d2);
  assert.equal(d2.fired.length, 1);
});

test('resolves open alerts when the device is back online or no longer qualifies', async () => {
  const d = makeDeps({ candidates: [dev({ id: 'back', minutes_silent: 1 }), dev({ id: 'still', minutes_silent: 90 }), dev({ id: 'maint', minutes_silent: 90, in_maintenance: true })],
    open: ['back', 'still', 'maint', 'gone'], raised: new Set(['still:warning']) });
  const r = await processDeviceOfflineSweep(d);
  assert.deepEqual(r.resolved.sort(), ['back', 'gone']);
  assert.deepEqual(d.resolved[0], { agent_device_id: d.resolved[0].agent_device_id, check_type: OFFLINE_CHECK_TYPE, severity: 'info' });
});

test('switch off => nothing queried, fired or resolved', async () => {
  const d = makeDeps({ candidates: [dev()], open: ['d1'], settings: { offlineEnabled: false } });
  await processDeviceOfflineSweep(d);
  assert.equal(d.queries.length, 0);
  assert.equal(d.fired.length + d.resolved.length, 0);
});

test('runOfflineAlertSweep never throws (loader or sweep failure)', async () => {
  const o = console.error; const seen = [];
  console.error = (...a) => seen.push(a.join(' '));
  try {
    await runOfflineAlertSweep(async () => { throw new Error('load boom'); });
    await runOfflineAlertSweep(async () => ({ processDeviceOfflineSweep: async () => { throw new Error('sweep boom'); } }));
    let called = 0;
    await runOfflineAlertSweep(async () => ({ processDeviceOfflineSweep: async () => { called++; } }));
    assert.equal(called, 1);
  } finally { console.error = o; }
  assert.equal(seen.length, 2);
});

test('sweep applies per-type thresholds and the SELECT includes device_type', async () => {
  const d = makeDeps({ candidates: [dev({ id: 'lap', device_type: 'laptop', minutes_silent: 120 }), dev({ id: 'lap2', device_type: 'laptop', minutes_silent: 1440 }),
    dev({ id: 'lap3', device_type: 'laptop', minutes_silent: 4320 }), dev({ id: 'desk', device_type: 'desktop', minutes_silent: 120 }), dev({ id: 'nul', device_type: null, minutes_silent: 30 })] });
  await processDeviceOfflineSweep(d);
  assert.match(d.queries[0].sql, /d\.device_type/);
  assert.deepEqual(d.fired.map(f => [f.agent_device_id, f.severity]), [['lap2', 'warning'], ['lap3', 'critical'], ['desk', 'warning'], ['nul', 'warning']]);
});

test('resolution uses the per-type warning threshold', async () => {
  const d = makeDeps({ candidates: [dev({ id: 'lap', device_type: 'laptop', minutes_silent: 120 }), dev({ id: 'lapOld', device_type: 'laptop', minutes_silent: 1500 }), dev({ id: 'desk', device_type: 'desktop', minutes_silent: 120 })],
    open: ['lap', 'lapOld', 'desk'], raised: new Set(['lapOld:warning', 'desk:warning']) });
  const r = await processDeviceOfflineSweep(d);
  assert.deepEqual(r.resolved, ['lap']);
});
