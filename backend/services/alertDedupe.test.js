// Alert dedupe + metric label regression (2026-12-06).
// Bug: detectAndCreateAlerts called hasRecentSimilarAlert(agentId, configId, 15)
// against (agentId, metricType, alertType, minutes) so it never matched -> one
// new alert per config per metrics report (~318k rows). Also alerts were
// labelled by the highest of cpu/mem/disk instead of the analyzed metric.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertHistoryService } from './alertHistoryService.js';
import { detectAndCreateAlerts } from './confluenceDetectionService.js';

const MIN = 60 * 1000;

// In-memory alert_history with the rule the SQL encodes, driven by the bound params.
function makeStore() {
  const s = { now: Date.parse('2026-12-06T00:00:00Z'), rows: [], calls: [], nextId: 1 };
  s.query = async (sql, params) => {
    s.calls.push({ sql, params });
    const [agent, metric, type, sev, openHours, cooldownMins] = params;
    const hit = s.rows.find(r => r.agent_id === agent && r.metric_type === metric &&
      r.alert_type === type && r.severity === sev && (
        (r.resolved_at == null && r.triggered_at > s.now - openHours * 60 * MIN) ||
        (r.resolved_at != null && r.resolved_at > s.now - cooldownMins * MIN)));
    return { rows: hit ? [{ id: hit.id }] : [] };
  };
  return s;
}

function makeDeps(store, metricsWithSignals = ['cpu', 'memory', 'disk']) {
  const seen = [];
  const history = {
    hasRecentSimilarAlert: (a, m, t, sv) =>
      alertHistoryService.hasRecentSimilarAlert(a, m, t, sv, { query: store.query }),
    saveAlert: async (d) => {
      seen.push(d);
      const row = { id: store.nextId++, agent_id: d.agent_id, metric_type: d.metric_type,
        alert_type: d.alert_type, severity: d.severity, triggered_at: store.now, resolved_at: null };
      store.rows.push(row);
      return row;
    },
  };
  const config = { id: 7, enabled: true, alert_name: 'Low', alert_type: 'low_utilization',
    min_indicator_count: 2, rsi_thresholds: { enabled: true }, stochastic_thresholds: { enabled: true } };
  return {
    seen,
    deps: {
      getAllConfigs: async () => [config],
      alertHistoryService: history,
      calculateIndicators: async (_a, _n, metric) => metricsWithSignals.includes(metric)
        ? { rsi: { value: 10, signal: 'low' }, stochastic: { k: 5, d: 5, signal: 'low' } } : null,
    },
  };
}
const METRIC = { cpu_percent: 5, memory_percent: 40, disk_percent: 59.7 };

test('hasRecentSimilarAlert binds (agent, metric, type, severity, hours, mins) and is parameterized', async () => {
  const store = makeStore();
  await alertHistoryService.hasRecentSimilarAlert('a1', 'cpu', 'low_utilization', 'low', { query: store.query });
  const { sql, params } = store.calls[0];
  assert.deepEqual(params.slice(0, 4), ['a1', 'cpu', 'low_utilization', 'low']);
  assert.equal(params.length, 6);
  assert.ok(!sql.includes('${') && !/INTERVAL '\d/.test(sql));
});

test('hasRecentSimilarAlert fails open on query error', async () => {
  const orig = console.error; console.error = () => {};
  try {
    const r = await alertHistoryService.hasRecentSimilarAlert('a', 'cpu', 't', 'low',
      { query: async () => { throw new Error('db down'); } });
    assert.equal(r, false);
  } finally { console.error = orig; }
});

test('24h of per-minute evaluations creates exactly one alert per key', async () => {
  const store = makeStore();
  const { deps, seen } = makeDeps(store, ['cpu']);
  for (let i = 0; i < 24 * 60 - 1; i++) {
    await detectAndCreateAlerts('a1', METRIC, deps);
    store.now += MIN;
  }
  assert.equal(seen.length, 1);
});

test('analyzes cpu, memory, disk separately; each labelled with its own metric', async () => {
  const store = makeStore();
  const { deps, seen } = makeDeps(store);
  await detectAndCreateAlerts('a1', METRIC, deps);
  assert.deepEqual(seen.map(s => s.metric_type).sort(), ['cpu', 'disk', 'memory']);
});

test('label is the analyzed metric, not the highest percent (disk=59.7 highest, only cpu analyzed)', async () => {
  const store = makeStore();
  const { deps, seen } = makeDeps(store, ['cpu']);
  await detectAndCreateAlerts('a1', METRIC, deps);
  assert.equal(seen[0].metric_type, 'cpu');
});

test('different severity still fires while lower-severity alert is open', async () => {
  const store = makeStore();
  const { deps, seen } = makeDeps(store, ['cpu']);
  await detectAndCreateAlerts('a1', METRIC, deps);
  deps.getAllConfigs = async () => [{ id: 7, enabled: true, alert_name: 'Low',
    alert_type: 'low_utilization', min_indicator_count: 2, rsi_thresholds: { enabled: true }, stochastic_thresholds: { enabled: true },
    williams_r_thresholds: { enabled: true } }];
  const base = deps.calculateIndicators;
  deps.calculateIndicators = async (...a) => { const i = await base(...a); return i && { ...i, williamsR: { value: -90, signal: 'low' } }; };
  await detectAndCreateAlerts('a1', METRIC, deps);
  assert.deepEqual(seen.map(s => s.severity), ['low', 'medium']);
});

test('resolved within 60 min suppresses; resolved older fires again', async () => {
  const store = makeStore();
  const { deps, seen } = makeDeps(store, ['cpu']);
  await detectAndCreateAlerts('a1', METRIC, deps);
  store.rows[0].resolved_at = store.now + 5 * MIN;
  store.now += 30 * MIN;
  await detectAndCreateAlerts('a1', METRIC, deps);
  assert.equal(seen.length, 1);
  store.now += 40 * MIN; // 65 min after resolve
  await detectAndCreateAlerts('a1', METRIC, deps);
  assert.equal(seen.length, 2);
});

test('open alert re-raised after 24h', async () => {
  const store = makeStore();
  const { deps, seen } = makeDeps(store, ['cpu']);
  await detectAndCreateAlerts('a1', METRIC, deps);
  store.now += 24 * 60 * MIN + MIN;
  await detectAndCreateAlerts('a1', METRIC, deps);
  assert.equal(seen.length, 2);
});
