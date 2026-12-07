// Dispatch wiring tests for statAlertingService with fake deps (no DB).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dispatchAnomalyAlerts, nextSeverityState, evaluateDeviceSample, runTrendCycle, recomputeSeasonalBaselines, seasonalBaselineSql, TREND_SQL, configFromSettings,
} from './statAlertingService.js';
import { readFileSync } from 'node:fs';
import { healthCheckLabel } from './alertEscalationService.js';

const NOW = new Date('2026-07-14T20:00:00Z'); // Tuesday 13:00 PDT => bucket 2*24+13 = 61
const quiet = { error() {}, warn() {} };
const SETTINGS_ON = { enabled: true, sigmaWarn: 3, sigmaCritical: 4, sustainedMinutes: 15, clientVisible: false };
const GLOBAL = (m, med, madV) => ({ metric_type: m, bucket: -1, median: med, mad: madV, sample_count: 5000 });

// Stateful fake DB for baselines + anomaly state.
const fakeDb = ({ baselines = [], states = {} } = {}) => {
  const saved = {};
  return {
    saved,
    query: async (sql, params) => {
      if (/FROM agent_metric_seasonal_baselines/.test(sql)) return { rows: baselines };
      if (/SELECT metric_type, anomaly_started_at/.test(sql)) return { rows: Object.entries(states).map(([metric_type, v]) => ({ metric_type, ...v })) };
      if (/INSERT INTO agent_anomaly_state/.test(sql)) { saved[params[1]] = { started: params[2], fired: params[5], firedSeverity: params[6], critStarted: params[7], sql }; return { rows: [] }; }
      throw new Error(`unexpected sql: ${sql}`);
    },
  };
};
const mkDeps = (over = {}) => {
  const fires = []; const legacy = [];
  return {
    fires, legacy,
    deps: {
      now: () => NOW, log: quiet,
      getStatSettings: async () => SETTINGS_ON,
      getAlertConfigId: async () => 42,
      fire: async (i) => { fires.push(i); return { fired: true }; },
      legacyEvaluate: async (id, row) => { legacy.push([id, row]); return [{ metric_type: 'cpu_percent', value: 99 }]; },
      ...over,
    },
  };
};
const INPUT = (row) => ({ agent_id: 'dev-1', business_id: 'biz-1', device_name: 'box', metricsRow: row });
const startedAgo = (min) => new Date(NOW.getTime() - min * 60000).toISOString();

test('switch OFF uses the legacy path and its old check_type/severity; stat queries never run', async () => {
  const { deps, fires, legacy } = mkDeps({ getStatSettings: async () => ({ ...SETTINGS_ON, enabled: false }), query: async () => { throw new Error('no stat queries expected'); } });
  const out = await dispatchAnomalyAlerts(INPUT({ cpu_percent: 99 }), deps);
  assert.equal(out.path, 'legacy'); assert.equal(legacy.length, 1);
  assert.equal(fires.length, 1); assert.equal(fires[0].check_type, 'metric_anomaly_cpu_percent'); assert.equal(fires[0].severity, 'warning');
  assert.equal(fires[0].alertConfigId, undefined);
});

test('switch ON: first anomalous sample only starts the clock; sustained 15 min fires once with the internal config', async () => {
  const db = fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3)] });
  let { deps, fires, legacy } = mkDeps({ query: db.query });
  let out = await dispatchAnomalyAlerts(INPUT({ cpu_percent: 80 }), deps);
  assert.equal(out.path, 'statistical'); assert.equal(fires.length, 0); assert.equal(legacy.length, 0);
  assert.ok(db.saved.cpu_percent.started instanceof Date);

  // 10 minutes in: not yet
  const db2 = fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3)], states: { cpu_percent: { anomaly_started_at: startedAgo(10), alert_fired_at: null } } });
  ({ deps, fires } = mkDeps({ query: db2.query }));
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 80 }), deps);
  assert.equal(fires.length, 0);

  // 16 minutes in: fires
  const db3 = fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3)], states: { cpu_percent: { anomaly_started_at: startedAgo(16), alert_fired_at: null } } });
  ({ deps, fires } = mkDeps({ query: db3.query }));
  out = await dispatchAnomalyAlerts(INPUT({ cpu_percent: 80 }), deps);
  assert.equal(out.fired, 1); assert.equal(fires.length, 1);
  assert.equal(fires[0].check_type, 'stat_anomaly_cpu_percent'); assert.equal(fires[0].severity, 'warning');
  assert.equal(fires[0].alertConfigId, 42); assert.equal(fires[0].business_id, 'biz-1');

  // already fired: no repeat
  const db4 = fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3)], states: { cpu_percent: { anomaly_started_at: startedAgo(60), alert_fired_at: startedAgo(40) } } });
  ({ deps, fires } = mkDeps({ query: db4.query }));
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 80 }), deps);
  assert.equal(fires.length, 0);
});

test('switch ON: a normal reading resets the clock; low values never alert; uses cfg sustainedMinutes', async () => {
  const db = fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3)], states: { cpu_percent: { anomaly_started_at: startedAgo(30), alert_fired_at: null } } });
  const { deps, fires } = mkDeps({ query: db.query });
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 22 }), deps);
  assert.equal(fires.length, 0); assert.equal(db.saved.cpu_percent.started, null);
  const db2 = fakeDb({ baselines: [GLOBAL('cpu_percent', 80, 3)], states: { cpu_percent: { anomaly_started_at: startedAgo(30), alert_fired_at: null } } });
  const m = mkDeps({ query: db2.query });
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 2 }), m.deps);
  assert.equal(m.fires.length, 0);
  // sustainedMinutes 5 from settings: 10 minutes in now fires
  const db3 = fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3)], states: { cpu_percent: { anomaly_started_at: startedAgo(10), alert_fired_at: null } } });
  const s = mkDeps({ query: db3.query, getStatSettings: async () => ({ ...SETTINGS_ON, sustainedMinutes: 5 }) });
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 80 }), s.deps);
  assert.equal(s.fires.length, 1);
});

test('switch ON: seasonal bucket preferred; falls back to global when the bucket has too few samples', async () => {
  const seasonal = { metric_type: 'cpu_percent', bucket: 61, median: 75, mad: 3, sample_count: 300 };   // 80 is normal here
  const states = { cpu_percent: { anomaly_started_at: startedAgo(20), alert_fired_at: null } };
  let m = mkDeps({ query: fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3), seasonal], states }).query });
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 80 }), m.deps);
  assert.equal(m.fires.length, 0);
  m = mkDeps({ query: fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3), { ...seasonal, sample_count: 10 }], states }).query });
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 80 }), m.deps);
  assert.equal(m.fires.length, 1);
});

test('hard threshold fires critical even with no baseline', async () => {
  const states = { disk_percent: { anomaly_started_at: startedAgo(20), alert_fired_at: null } };
  const m = mkDeps({ query: fakeDb({ baselines: [], states }).query });
  await dispatchAnomalyAlerts(INPUT({ disk_percent: 93 }), m.deps);
  assert.equal(m.fires.length, 1); assert.equal(m.fires[0].severity, 'critical'); assert.equal(m.fires[0].check_type, 'stat_anomaly_disk_percent');
});

test('one failing metric does not stop the others; a missing internal config row never dispatches', async () => {
  const states = {
    cpu_percent: { anomaly_started_at: startedAgo(20), alert_fired_at: null },
    memory_percent: { anomaly_started_at: startedAgo(20), alert_fired_at: null },
  };
  const baselines = [GLOBAL('cpu_percent', 20, 3), GLOBAL('memory_percent', 40, 2)];
  const seen = [];
  const m = mkDeps({
    query: fakeDb({ baselines, states }).query,
    fire: async (i) => { seen.push(i.check_type); if (i.check_type.endsWith('cpu_percent')) throw new Error('boom'); return { fired: true }; },
  });
  const out = await dispatchAnomalyAlerts(INPUT({ cpu_percent: 90, memory_percent: 85 }), m.deps);
  assert.deepEqual(seen, ['stat_anomaly_cpu_percent', 'stat_anomaly_memory_percent']);
  assert.equal(out.fired, 1);
  const none = mkDeps({ query: fakeDb({ baselines, states }).query, getAlertConfigId: async () => null });
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 90 }), none.deps);
  assert.equal(none.fires.length, 0);
});

test('dispatchAnomalyAlerts never throws into the write path', async () => {
  const m = mkDeps({ getStatSettings: async () => { throw new Error('db down'); } });
  const out = await dispatchAnomalyAlerts(INPUT({ cpu_percent: 99 }), m.deps);
  assert.equal(out.path, 'error');
});

const trendRows = (id, name, start, slope, { n = 288, endAgoMin = 5 } = {}) => {
  const end = NOW.getTime() - endAgoMin * 60000;
  return Array.from({ length: n }, (_, i) => {
    const t = end - (n - 1 - i) * 300000;
    const day = (t - (end - (n - 1) * 300000)) / 86400000;
    return { agent_device_id: id, business_id: 'biz-' + id, device_name: name, bucket_ts: new Date(t),
      disk_percent: start + slope * day + 0.05 * Math.sin(i * 1.7), memory_percent: 30 + 0.05 * Math.sin(i) };
  });
};

test('trend cycle: one set-based query, fires for the rising device only, isolates a failing device, honours stale data', async () => {
  const rows = [
    ...trendRows('A', 'a', 77, 1.8),               // fires warning
    ...trendRows('B', 'b', 10, 0),                 // flat: nothing
    ...trendRows('C', 'c', 88, 1.8),               // fire throws
    ...trendRows('D', 'd', 77, 1.8, { endAgoMin: 120 }), // stale: skipped
    ...trendRows('E', 'e', 88, 1.8),               // still processed after C failed
  ];
  let queries = 0; const fired = [];
  const m = mkDeps({
    query: async (sql) => { queries++; assert.equal(sql, TREND_SQL); return { rows }; },
    fire: async (i) => { if (i.agent_device_id === 'C') throw new Error('boom'); fired.push([i.agent_device_id, i.check_type, i.severity]); return {}; },
  });
  const out = await runTrendCycle(m.deps, NOW);
  assert.equal(queries, 1);
  assert.deepEqual(fired, [['A', 'stat_trend_disk_percent', 'warning'], ['E', 'stat_trend_disk_percent', 'critical']]);
  assert.deepEqual([out.devices, out.fired, out.failed], [5, 2, 1]);
});

test('trend cycle: switch off does nothing and does not query', async () => {
  const m = mkDeps({ getStatSettings: async () => ({ ...SETTINGS_ON, enabled: false }), query: async () => { throw new Error('no'); } });
  assert.equal((await runTrendCycle(m.deps, NOW)).ran, false);
});

test('trend SQL covers only active, non-deleted, monitored, recently heartbeating devices in one statement', () => {
  for (const frag of ['ad.is_active = true', 'ad.soft_delete = false', 'ad.monitoring_enabled = true', 'ad.last_heartbeat >=', "interval '24 hours'"]) {
    assert.ok(TREND_SQL.includes(frag), frag);
  }
  assert.equal((TREND_SQL.match(/;/g) || []).length, 0);
});

test('nightly seasonal baselines: set-based per metric, a failing metric does not stop the rest, tz is a parameter', async () => {
  const calls = [];
  const errors = [];
  const run = async (sql, params) => {
    calls.push([sql, params]);
    if (/INSERT INTO agent_metric_seasonal_baselines/.test(sql) && params[4] === 'memory_percent') throw new Error('overflow');
    return { rowCount: 7 };
  };
  const out = await recomputeSeasonalBaselines({ query: run, logError: (e) => errors.push(e) });
  assert.deepEqual(out, { upserted: 14, failed: 1 });
  assert.match(errors[0], /memory_percent/);
  const inserts = calls.filter(([s]) => /INSERT INTO/.test(s));
  assert.equal(inserts.length, 3);                       // one statement per metric, no per-row loop
  assert.equal(inserts[0][1][3], 'America/Los_Angeles'); // Pacific via timezoneService
  assert.ok(!inserts[0][0].includes('America/Los_Angeles'));
});

test('seasonalBaselineSql only accepts whitelisted metric columns (no injection)', () => {
  assert.throws(() => seasonalBaselineSql('cpu_percent; DROP TABLE agent_metrics'));
  assert.throws(() => seasonalBaselineSql('load_average_1m'));
  assert.match(seasonalBaselineSql('disk_percent'), /disk_percent::float8/);
});

test('configFromSettings maps sigma/sustained and ignores junk', () => {
  const c = configFromSettings({ sigmaWarn: 4, sigmaCritical: 6, sustainedMinutes: 'x' });
  assert.deepEqual([c.sigmaWarn, c.sigmaCritical, c.sustainedMinutes], [4, 6, 15]);
});

test('alert labels for the new check types are human readable', () => {
  assert.equal(healthCheckLabel('stat_anomaly_cpu_percent'), 'Unusual CPU usage');
  assert.equal(healthCheckLabel('stat_trend_disk_percent'), 'Disk filling up');
  assert.equal(healthCheckLabel('stat_trend_memory_percent'), 'Memory climbing');
});

// ---------------------------------------------------------------------------------------------
// Severity escalation inside an episode (migration 101)
// ---------------------------------------------------------------------------------------------
const MIN = 60000;
const T0 = new Date('2026-07-14T20:00:00Z');
const at = (min) => new Date(T0.getTime() + min * MIN);
const WARN = { fire: true, severity: 'warning' };
const CRIT = { fire: true, severity: 'critical' };
const OK = { fire: false, severity: null };
// Drive nextSeverityState over [minute, ev] samples, feeding the saved state back in.
const run = (samples, sustained = 15) => {
  let st = null; const out = [];
  for (const [min, ev] of samples) {
    const r = nextSeverityState(st, 50, ev, at(min), sustained);
    st = r.state; if (r.fire) out.push([min, r.severity]);
  }
  return { out, st };
};

test('severity: warning episode then critical sustained => exactly one warning and one critical', () => {
  const samples = [];
  for (let m = 0; m <= 20; m += 5) samples.push([m, WARN]);          // warning fires at 15
  for (let m = 25; m <= 70; m += 5) samples.push([m, CRIT]);         // critical from 25, sustained at 40
  const { out } = run(samples);
  assert.deepEqual(out, [[15, 'warning'], [40, 'critical']]);
});

test('severity: a brief critical after a long warning episode does NOT fire', () => {
  const samples = [];
  for (let m = 0; m <= 60; m += 5) samples.push([m, WARN]);
  samples.push([65, CRIT], [70, CRIT], [75, WARN], [80, WARN]);       // only 5 min critical
  assert.deepEqual(run(samples).out, [[15, 'warning']]);
});

test('severity: critical then back to warning fires nothing extra; critical run restarts if it recurs briefly', () => {
  const samples = [];
  for (let m = 0; m <= 15; m += 5) samples.push([m, WARN]);
  for (let m = 20; m <= 40; m += 5) samples.push([m, CRIT]);          // critical at 35
  samples.push([45, WARN], [50, WARN], [55, CRIT], [60, CRIT]);       // already critical-fired: nothing more
  assert.deepEqual(run(samples).out, [[15, 'warning'], [35, 'critical']]);
});

test('severity: critical-run gap resets its clock (warning between criticals)', () => {
  const samples = [];
  for (let m = 0; m <= 15; m += 5) samples.push([m, WARN]);            // warning fires at 15
  samples.push([20, CRIT], [25, CRIT], [30, WARN], [35, CRIT], [40, CRIT], [45, CRIT]); // 35..45 = 10 < 15
  assert.deepEqual(run(samples).out, [[15, 'warning']]);
});

test('severity: back to normal resets everything; the next anomaly is a fresh episode', () => {
  const samples = [];
  for (let m = 0; m <= 15; m += 5) samples.push([m, WARN]);
  samples.push([20, OK]);
  for (let m = 25; m <= 45; m += 5) samples.push([m, WARN]);           // fresh clock from 25, fires at 40
  const { out, st } = run(samples);
  assert.deepEqual(out, [[15, 'warning'], [40, 'warning']]);
  const reset = nextSeverityState(st, 1, OK, at(50), 15).state;
  assert.deepEqual([reset.anomaly_started_at, reset.alert_fired_at, reset.fired_severity, reset.critical_started_at], [null, null, null, null]);
});

test('severity: direct critical first fire records fired_severity=critical and never re-fires', () => {
  const samples = [];
  for (let m = 0; m <= 60; m += 5) samples.push([m, CRIT]);
  const { out, st } = run(samples);
  assert.deepEqual(out, [[15, 'critical']]);
  assert.equal(st.fired_severity, 'critical');
});

test('severity: first fire keeps the existing rule (fires with the reading severity once the episode is sustained)', () => {
  const samples = [];
  for (let m = 0; m <= 10; m += 5) samples.push([m, WARN]);
  samples.push([15, CRIT], [20, CRIT], [35, CRIT]);                    // first fire at 15 as critical; no repeat
  const { out, st } = run(samples);
  assert.deepEqual(out, [[15, 'critical']]);
  assert.equal(st.fired_severity, 'critical');
});

test('severity: legacy row (alert_fired_at set, fired_severity null) is treated as an already-fired warning', () => {
  const cur = { anomaly_started_at: at(-60), alert_fired_at: at(-40), fired_severity: null, critical_started_at: at(-20) };
  const r = nextSeverityState(cur, 99, CRIT, at(0), 15);
  assert.equal(r.fire, true); assert.equal(r.severity, 'critical');
});

test('evaluateDeviceSample: warning then critical end to end via SQL state, dispatching critical with the same helper', async () => {
  // State machine fed through a stateful fake table (only the columns the service selects/writes).
  let row = null; const queries = [];
  const q = async (sql, params) => {
    queries.push(sql);
    if (/FROM agent_metric_seasonal_baselines/.test(sql)) return { rows: [GLOBAL('disk_percent', 50, 2)] };
    if (/SELECT metric_type, anomaly_started_at/.test(sql)) return { rows: row ? [{ metric_type: 'disk_percent', ...row }] : [] };
    if (/INSERT INTO agent_anomaly_state/.test(sql)) {
      row = { anomaly_started_at: params[2], alert_fired_at: params[5], fired_severity: params[6], critical_started_at: params[7] };
      return { rows: [] };
    }
    throw new Error(`unexpected sql: ${sql}`);
  };
  const fires = [];
  const base = { log: quiet, getAlertConfigId: async () => 42, fire: async (i) => { fires.push([i.severity, i.check_type]); return {}; } };
  const step = (min, disk) => evaluateDeviceSample(INPUT({ disk_percent: disk }), SETTINGS_ON, { ...base, query: q, now: () => at(min) });
  for (let m = 0; m <= 20; m += 5) await step(m, 80);   // warning (z high, below hard 90) fires at 15
  for (let m = 25; m <= 60; m += 5) await step(m, 92);  // hard-limit critical, sustained at 40
  assert.deepEqual(fires, [['warning', 'stat_anomaly_disk_percent'], ['critical', 'stat_anomaly_disk_percent']]);
});

test('severity: persistence SQL is parameterized and includes the new columns', async () => {
  const db = fakeDb({ baselines: [GLOBAL('cpu_percent', 20, 3)] });
  const m = mkDeps({ query: db.query });
  await dispatchAnomalyAlerts(INPUT({ cpu_percent: 80 }), m.deps);
  const sql = db.saved.cpu_percent.sql;
  assert.match(sql, /fired_severity, critical_started_at\)\s+VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8\)/);
  assert.match(sql, /fired_severity = EXCLUDED\.fired_severity, critical_started_at = EXCLUDED\.critical_started_at/);
  assert.doesNotMatch(sql, /warning|critical'/);
  assert.equal(db.saved.cpu_percent.firedSeverity, null);
});

test('migration 101: idempotent ADD COLUMN IF NOT EXISTS for both columns, rollback documented', () => {
  const sql = readFileSync(new URL('../migrations/101_anomaly_state_severity.sql', import.meta.url), 'utf8');
  assert.match(sql, /ALTER TABLE agent_anomaly_state ADD COLUMN IF NOT EXISTS fired_severity VARCHAR\(10\)/);
  assert.match(sql, /ALTER TABLE agent_anomaly_state ADD COLUMN IF NOT EXISTS critical_started_at TIMESTAMPTZ/);
  assert.match(sql, /ROLLBACK:[\s\S]*DROP COLUMN IF EXISTS fired_severity[\s\S]*DROP COLUMN IF EXISTS critical_started_at/);
  assert.doesNotMatch(sql, /\bDROP TABLE\b|\bDELETE FROM\b/);
});

test('trend path: severity changes warning -> critical reach the pipeline (no local gate) and the pipeline dedupes per severity', async () => {
  // ETA ~ (95-85)/1.8 = 5.5d => warning; later cycle higher start => ETA < 3d => critical.
  const fired = [];
  const mk = (rows) => mkDeps({ query: async () => ({ rows }), fire: async (i) => { fired.push(i.severity); return {}; } });
  await runTrendCycle(mk(trendRows('A', 'a', 80, 1.8)).deps, NOW);
  await runTrendCycle(mk(trendRows('A', 'a', 88, 1.8)).deps, NOW);
  assert.deepEqual(fired, ['warning', 'critical']);
  const src = readFileSync(new URL('./alertEscalationService.js', import.meta.url), 'utf8');
  const start = src.indexOf('export async function findOpenHealthCheckAlert');
  const block = src.slice(start, start + 1200);   // dedupe SQL lives in findOpenHealthCheckAlert
  assert.match(block, /AND severity = \$2/);   // a warning in the window does not swallow a critical
});
