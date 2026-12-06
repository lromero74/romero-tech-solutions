/**
 * Statistical alerting service (DB + dispatch). Pure maths lives in statAlerting.js.
 *
 *   dispatchAnomalyAlerts()          per metrics POST (registration.js). Switch ON: seasonal robust-z
 *                                    evaluation, sustained via nextAnomalyState. Switch OFF: the
 *                                    previous fixed-2-sigma path (evaluateMetricsForAnomalies), unchanged.
 *   runTrendCycle() / start/stopTrendScheduler()   15-minute regression trend evaluation (disk, memory).
 *   recomputeSeasonalBaselines()     nightly (agentMonitoringService): 28-day median/MAD per Pacific
 *                                    hour-of-week bucket + global, one set-based statement per metric.
 *
 * Alerts go through alertEscalationService.processHealthCheckResult (dedupe, cooldown, maintenance
 * suppression) and are INTERNAL ONLY: they attach to the client_visible=false alert_configurations row
 * 'Statistical Alert (internal)' (migration 100). If that row is missing we do NOT dispatch, because
 * the shared health-check config is client visible.
 */
import { query as dbQuery } from '../config/database.js';
import { timezoneService } from '../utils/timezoneUtils.js';
import { nextAnomalyState, evaluateMetricsForAnomalies } from './anomalyDetectionService.js';
import { getStatSettings } from './alertRuleSettings.js';
import {
  STAT_METRICS, GLOBAL_BUCKET, mergeConfig, hourOfWeek, selectBaseline, evaluateDeviation, evaluateTrend,
} from './statAlerting.js';

export const STAT_ALERT_CONFIG_NAME = 'Statistical Alert (internal)';
export const BASELINE_WINDOW_DAYS = 28;
export const TREND_INTERVAL_MS = 15 * 60 * 1000;
export const STALE_SAMPLE_MS = 60 * 60 * 1000;
export const MIN_STORED_BUCKET_SAMPLES = 25; // seasonal rows below this are not stored at all
// Fallback column names on a raw agent payload (registration stores cpu_percent || cpu_usage, ...).
const ALT_COLUMN = Object.freeze({ cpu_percent: 'cpu_usage', memory_percent: 'memory_usage', disk_percent: 'disk_usage' });

const log = {
  error: (...a) => console.error(...a),
  warn: (...a) => console.warn(...a),
};

let internalConfigId = null;
export function resetInternalConfigCache() { internalConfigId = null; }

async function lookupInternalConfigId(run) {
  if (internalConfigId !== null) return internalConfigId;
  const { rows } = await run('SELECT id FROM alert_configurations WHERE alert_name = $1 LIMIT 1', [STAT_ALERT_CONFIG_NAME]);
  if (!rows || !rows[0]) return null;
  internalConfigId = rows[0].id;
  return internalConfigId;
}

async function defaultFire(input) {
  const { alertEscalationService } = await import('./alertEscalationService.js');
  return alertEscalationService.processHealthCheckResult(input);
}

const defaultDeps = () => ({
  query: dbQuery,
  now: () => new Date(),
  fire: defaultFire,
  getStatSettings: () => getStatSettings(dbQuery),
  legacyEvaluate: evaluateMetricsForAnomalies,
  getAlertConfigId: () => lookupInternalConfigId(dbQuery),
  log,
});

const resolveDeps = (deps) => ({ ...defaultDeps(), ...(deps || {}) });

/** Settings (+ defaults) -> evaluator cfg. */
export function configFromSettings(settings = {}) {
  const cfg = {};
  for (const k of ['sigmaWarn', 'sigmaCritical', 'sustainedMinutes']) if (Number.isFinite(Number(settings[k]))) cfg[k] = Number(settings[k]);
  return mergeConfig(cfg);
}

async function dispatch(d, base, metric, kind, ev) {
  const configId = await d.getAlertConfigId();
  if (!configId) {
    d.log.warn('statAlerting: internal alert config row missing (migration 100); not dispatching to avoid client-visible leakage');
    return { fired: false, reason: 'internal config missing' };
  }
  return d.fire({
    agent_device_id: base.agent_device_id,
    business_id: base.business_id,
    device_name: base.device_name,
    check_type: `${kind}_${metric}`,
    severity: ev.severity,
    payload: { ...ev.details, reason: ev.reason },
    description: ev.reason + '.',
    alertConfigId: configId,
  });
}

/**
 * Severity-aware episode state (PURE). Wraps nextAnomalyState (unchanged, legacy path) and adds:
 *   critical_started_at  set on the first critical reading of an unbroken run, cleared when the
 *                        reading is no longer critical (or normal)
 *   fired_severity       highest severity alerted this episode; reset on a normal reading
 * Fires when (a) the first-fire rule triggers (severity = the reading's severity, as before), or (b) an episode already fired as
 * 'warning' and critical has now been sustained >= sustainedMinutes (exactly one upgrade).
 * Returns { state, fire, severity }.
 */
export function nextSeverityState(currentState, value, ev, now = new Date(), sustainedMinutes = 15) {
  const anomalous = !!(ev && ev.fire);
  const { state: base, fire: baseFire } = nextAnomalyState(currentState, value, anomalous, now, sustainedMinutes);
  if (!anomalous) return { state: { ...base, fired_severity: null, critical_started_at: null }, fire: false, severity: null };
  const isCritical = ev.severity === 'critical';
  const critStart = isCritical
    ? (currentState && currentState.critical_started_at ? new Date(currentState.critical_started_at) : now)
    : null;
  const critSustained = isCritical && now.getTime() - critStart.getTime() >= sustainedMinutes * 60 * 1000;
  const alreadyFired = !!(currentState && currentState.alert_fired_at);
  const priorSeverity = alreadyFired ? (currentState.fired_severity || 'warning') : null;
  let fire = baseFire; let severity = baseFire ? ev.severity : null;
  if (!baseFire && alreadyFired && priorSeverity === 'warning' && critSustained) { fire = true; severity = 'critical'; }
  return {
    state: {
      ...base,
      alert_fired_at: fire ? now : base.alert_fired_at,
      fired_severity: fire ? severity : priorSeverity,
      critical_started_at: critStart,
    },
    fire,
    severity,
  };
}

/** Statistical per-sample evaluation for one device. Per-metric failures are isolated. */
export async function evaluateDeviceSample({ agent_id, business_id, device_name, metricsRow }, settings, d) {
  const cfg = configFromSettings(settings);
  const now = d.now();
  const bucket = hourOfWeek(now);
  const [baseRes, stateRes] = await Promise.all([
    d.query(
      `SELECT metric_type, bucket, median, mad, sample_count
         FROM agent_metric_seasonal_baselines
        WHERE agent_device_id = $1 AND metric_type = ANY($2::text[]) AND bucket IN ($3, $4)`,
      [agent_id, STAT_METRICS, bucket === null ? GLOBAL_BUCKET : bucket, GLOBAL_BUCKET]),
    d.query(
      `SELECT metric_type, anomaly_started_at, alert_fired_at, fired_severity, critical_started_at FROM agent_anomaly_state
        WHERE agent_device_id = $1 AND metric_type = ANY($2::text[])`,
      [agent_id, STAT_METRICS]),
  ]);
  const baselines = {};
  for (const r of baseRes.rows) (baselines[r.metric_type] ||= {})[Number(r.bucket)] = r;
  const states = Object.fromEntries(stateRes.rows.map((r) => [r.metric_type, r]));
  const fired = [];
  for (const metric of STAT_METRICS) {
    try {
      const raw = metricsRow[metric] ?? metricsRow[ALT_COLUMN[metric]];
      if (raw === null || raw === undefined) continue;
      const value = Number(raw);
      const ev = evaluateDeviation(metric, value, selectBaseline(baselines[metric] || {}, bucket, cfg), cfg);
      if (!ev) continue;
      const { state, fire, severity } = nextSeverityState(states[metric] || null, value, ev, now, cfg.sustainedMinutes);
      await d.query(
        `INSERT INTO agent_anomaly_state (agent_device_id, metric_type, anomaly_started_at, last_value, last_observed_at, alert_fired_at, fired_severity, critical_started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (agent_device_id, metric_type) DO UPDATE
           SET anomaly_started_at = EXCLUDED.anomaly_started_at, last_value = EXCLUDED.last_value,
               last_observed_at = EXCLUDED.last_observed_at, alert_fired_at = EXCLUDED.alert_fired_at,
               fired_severity = EXCLUDED.fired_severity, critical_started_at = EXCLUDED.critical_started_at`,
        [agent_id, metric, state.anomaly_started_at, state.last_value, state.last_observed_at, state.alert_fired_at,
          state.fired_severity, state.critical_started_at]);
      if (fire) {
        // processHealthCheckResult dedupes per severity, so an upgrade's critical is not swallowed
        // by the earlier warning.
        await dispatch(d, { agent_device_id: agent_id, business_id, device_name }, metric, 'stat_anomaly', { ...ev, severity });
        fired.push({ metric, severity });
      }
    } catch (err) {
      d.log.error(`[statAlerting] evaluation failed for ${metric} on agent ${agent_id}: ${err.message}`);
    }
  }
  return fired;
}

/**
 * Entry point from the metrics POST handler. Never throws (the write path must not break).
 * Switch ON -> statistical path; OFF -> the legacy fixed-2-sigma path exactly as before.
 */
export async function dispatchAnomalyAlerts(input, deps) {
  const d = resolveDeps(deps);
  const { agent_id, business_id, device_name, metricsRow } = input;
  try {
    const settings = await d.getStatSettings();
    if (settings && settings.enabled === false) {
      const fired = await d.legacyEvaluate(agent_id, metricsRow);
      for (const f of fired) {
        d.fire({
          agent_device_id: agent_id, business_id, check_type: `metric_anomaly_${f.metric_type}`,
          severity: 'warning', payload: f, device_name,
        }).catch((err) => d.log.error('anomaly alert dispatch failed:', err));
      }
      return { path: 'legacy', fired: fired.length };
    }
    const fired = await evaluateDeviceSample({ agent_id, business_id, device_name, metricsRow }, settings, d);
    return { path: 'statistical', fired: fired.length };
  } catch (err) {
    d.log.error(`anomaly evaluation failed for agent ${agent_id}:`, err);
    return { path: 'error', fired: 0 };
  }
}

// ---------------------------------------------------------------------------------------------
// Trend evaluation (15-minute scheduler)
// ---------------------------------------------------------------------------------------------

// ONE set-based query: trailing 24h, 5-minute mean buckets, both trend metrics, active devices only.
export const TREND_SQL = `
  SELECT am.agent_device_id, ad.business_id, ad.device_name,
         to_timestamp(floor(extract(epoch FROM am.collected_at) / 300) * 300) AS bucket_ts,
         avg(am.disk_percent)::float8 AS disk_percent,
         avg(am.memory_percent)::float8 AS memory_percent
    FROM agent_metrics am
    JOIN agent_devices ad ON ad.id = am.agent_device_id
   WHERE am.collected_at >= now() - interval '24 hours'
     AND ad.is_active = true
     AND ad.soft_delete = false
     AND ad.monitoring_enabled = true
     AND ad.last_heartbeat >= now() - interval '30 minutes'
   GROUP BY am.agent_device_id, ad.business_id, ad.device_name, bucket_ts
   ORDER BY am.agent_device_id, bucket_ts`;

export async function runTrendCycle(deps, nowArg) {
  const d = resolveDeps(deps);
  const now = nowArg || d.now();
  const settings = await d.getStatSettings();
  if (settings && settings.enabled === false) return { ran: false, devices: 0, fired: 0, failed: 0 };
  const cfg = configFromSettings(settings);
  const { rows } = await d.query(TREND_SQL, []);
  const byDevice = new Map();
  for (const r of rows) {
    const k = r.agent_device_id;
    if (!byDevice.has(k)) byDevice.set(k, { agent_device_id: k, business_id: r.business_id, device_name: r.device_name, rows: [] });
    byDevice.get(k).rows.push(r);
  }
  let fired = 0; let failed = 0;
  for (const dev of byDevice.values()) {
    try {
      for (const metric of cfg.trend.metrics) {
        const series = dev.rows
          .filter((r) => r[metric] !== null && r[metric] !== undefined)
          .map((r) => ({ t: new Date(r.bucket_ts).getTime(), y: Number(r[metric]) }));
        if (series.length === 0) continue;
        if (now.getTime() - series[series.length - 1].t > STALE_SAMPLE_MS) continue; // stale data
        const ev = evaluateTrend(metric, series, cfg);
        if (ev && ev.fire) {
          await dispatch(d, dev, metric, 'stat_trend', ev);
          fired++;
        }
      }
    } catch (err) {
      failed++;
      d.log.error(`[statAlerting] trend evaluation failed for agent ${dev.agent_device_id}: ${err.message}`);
    }
  }
  return { ran: true, devices: byDevice.size, fired, failed };
}

let trendTimer = null;
let trendRunning = false;
export function startTrendScheduler({ intervalMs = TREND_INTERVAL_MS, deps } = {}) {
  if (trendTimer) return;
  const tick = async () => {
    if (trendRunning) return;
    trendRunning = true;
    try { await runTrendCycle(deps); } catch (err) { log.error('Statistical trend cycle failed:', err.message); } finally { trendRunning = false; }
  };
  trendTimer = setInterval(tick, intervalMs);
  trendTimer.unref?.();
  console.log('Statistical trend alert scheduler started (every 15 minutes)');
}
export function stopTrendScheduler() {
  if (trendTimer) { clearInterval(trendTimer); trendTimer = null; }
}

// ---------------------------------------------------------------------------------------------
// Nightly seasonal baselines
// ---------------------------------------------------------------------------------------------

// Metric column names are interpolated from this fixed whitelist only (never from input).
export function seasonalBaselineSql(column) {
  if (!STAT_METRICS.includes(column)) throw new Error(`unsupported metric column: ${column}`);
  return `
    WITH s AS (
      SELECT agent_device_id, ${column}::float8 AS v,
             (EXTRACT(DOW FROM collected_at AT TIME ZONE $4::text)::int * 24
              + EXTRACT(HOUR FROM collected_at AT TIME ZONE $4::text)::int) AS bucket
        FROM agent_metrics
       WHERE collected_at >= now() - make_interval(days => $1::int) AND ${column} IS NOT NULL
    ), x AS (
      SELECT agent_device_id, bucket, v FROM s
      UNION ALL
      SELECT agent_device_id, -1, v FROM s
    ), med AS (
      SELECT agent_device_id, bucket,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY v) AS m, count(*) AS n
        FROM x
       GROUP BY agent_device_id, bucket
      HAVING count(*) >= CASE WHEN bucket = -1 THEN $3::int ELSE $2::int END
    ), res AS (
      SELECT x.agent_device_id, x.bucket, med.m AS median, med.n AS n,
             1.4826 * percentile_cont(0.5) WITHIN GROUP (ORDER BY abs(x.v - med.m)) AS mad
        FROM x
        JOIN med ON med.agent_device_id = x.agent_device_id AND med.bucket = x.bucket
       GROUP BY x.agent_device_id, x.bucket, med.m, med.n
    )
    INSERT INTO agent_metric_seasonal_baselines
      (agent_device_id, metric_type, bucket, median, mad, sample_count, window_days, computed_at)
    SELECT agent_device_id, $5::varchar, bucket::smallint, median::numeric(20,4), mad::numeric(20,4), n::int, $1::int, now()
      FROM res
    ON CONFLICT (agent_device_id, metric_type, bucket) DO UPDATE
      SET median = EXCLUDED.median, mad = EXCLUDED.mad, sample_count = EXCLUDED.sample_count,
          window_days = EXCLUDED.window_days, computed_at = now()`;
}

/** Nightly job. One statement per metric; a failing metric is logged and the others still run. */
export async function recomputeSeasonalBaselines(deps = {}) {
  const run = deps.query || dbQuery;
  const logError = deps.logError || ((...a) => console.error(...a));
  const cfg = mergeConfig();
  const tz = deps.timezone || timezoneService.businessTimezone;
  let upserted = 0; let failed = 0;
  for (const metric of STAT_METRICS) {
    try {
      const res = await run(seasonalBaselineSql(metric), [BASELINE_WINDOW_DAYS, MIN_STORED_BUCKET_SAMPLES, cfg.minGlobalSamples, tz, metric]);
      upserted += res && Number.isFinite(res.rowCount) ? res.rowCount : 0;
      await run(
        `DELETE FROM agent_metric_seasonal_baselines WHERE metric_type = $1 AND computed_at < now() - interval '2 days'`,
        [metric]);
    } catch (err) {
      failed++;
      logError(`[statAlerting] seasonal baseline recompute failed for metric ${metric}: ${err.message}`);
    }
  }
  return { upserted, failed };
}

export const statAlertingService = {
  dispatchAnomalyAlerts, runTrendCycle, startTrendScheduler, stopTrendScheduler, recomputeSeasonalBaselines,
};
