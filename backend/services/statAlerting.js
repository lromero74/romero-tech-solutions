/**
 * Statistical alerting library (PURE: no DB, no clock, no I/O).
 *
 * Replaces stock-market-oscillator alerting with: robust z-scores against a
 * (seasonal) median/MAD baseline, absolute floors + minimum deltas, and a
 * regression trend with time-to-threshold. Companion modules:
 *   - statAlertingService.js  (DB queries, dispatch, schedulers, nightly baselines)
 *   - anomalyDetectionService.js nextAnomalyState (the sustained-minutes state machine)
 *
 * All alerting is HIGH SIDE ONLY for cpu/memory/disk percentages: a low value or a
 * declining series never alerts.
 */
import { timezoneService } from '../utils/timezoneUtils.js';

export const MAD_SCALE = 1.4826; // makes MAD comparable to a standard deviation for normal data
export const GLOBAL_BUCKET = -1;
export const HOURS_PER_WEEK = 168;
export const DAY_MS = 86400000;
export const STAT_METRICS = Object.freeze(['cpu_percent', 'memory_percent', 'disk_percent']);

export const DEFAULT_CONFIG = Object.freeze({
  sigmaWarn: 3,
  sigmaCritical: 4,
  sustainedMinutes: 15,
  minBucketSamples: 100,   // below this a seasonal bucket falls back to the global bucket
  minGlobalSamples: 1000,
  madFloor: 1e-6,          // absolute guard so we never divide by ~0
  metrics: Object.freeze({
    cpu_percent: Object.freeze({ label: 'CPU', floor: 60, minDelta: 15, hard: 95, minScale: 1.0 }),
    memory_percent: Object.freeze({ label: 'Memory', floor: 70, minDelta: 10, hard: 95, minScale: 1.0 }),
    disk_percent: Object.freeze({ label: 'Disk', floor: 75, minDelta: 3, hard: 90, minScale: 1.0 }),
  }),
  trend: Object.freeze({
    metrics: Object.freeze(['disk_percent', 'memory_percent']),
    windowHours: 24,
    bucketMinutes: 5,
    minPoints: 150,
    minR2: 0.8,
    minT: 3,
    target: 95,
    warnDays: 14,
    critDays: 3,
  }),
});

/** Shallow-per-section merge of caller overrides over DEFAULT_CONFIG (callers pass partial cfg). */
export function mergeConfig(cfg = {}) {
  const c = cfg || {};
  const metrics = {};
  for (const m of STAT_METRICS) metrics[m] = { ...DEFAULT_CONFIG.metrics[m], ...((c.metrics || {})[m] || {}) };
  return {
    ...DEFAULT_CONFIG,
    ...c,
    metrics,
    trend: { ...DEFAULT_CONFIG.trend, ...(c.trend || {}) },
  };
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const finiteList = (arr) => (Array.isArray(arr) ? arr.map(num).filter(Number.isFinite) : []);
const toMs = (t) => (t instanceof Date ? t.getTime() : Number(t));

export function median(values) {
  const a = finiteList(values).sort((x, y) => x - y);
  if (a.length === 0) return null;
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/** Scaled median absolute deviation (x1.4826). Null for an empty input. */
export function mad(values, med) {
  const a = finiteList(values);
  if (a.length === 0) return null;
  const m = isNum(med) ? med : median(a);
  return MAD_SCALE * median(a.map((v) => Math.abs(v - m)));
}

/**
 * Robust z-score. The scale is floored at max(mad, minScale, madFloor) so a perfectly flat
 * history (MAD = 0) or a tiny one can never produce an enormous z. Null for non-finite input.
 */
export function robustZ(value, med, madValue, { minScale = 1.0, madFloor = DEFAULT_CONFIG.madFloor } = {}) {
  const v = num(value);
  const m = num(med);
  if (!Number.isFinite(v) || !Number.isFinite(m)) return null;
  const d = num(madValue);
  const scale = Math.max(Number.isFinite(d) ? d : 0, Number(minScale) || 0, madFloor);
  return (v - m) / scale;
}

/**
 * Ordinary least squares over points [{t (ms or Date), y}]. slopePerDay is in y-units per day.
 * r2 is 0 for a flat series; tStat is slope / stderr(slope) (Infinity for a perfect non-flat fit).
 * fittedEnd is the fitted value at the last timestamp (less noisy than the last raw sample).
 */
export function linearTrend(points) {
  const pts = (Array.isArray(points) ? points : [])
    .map((p) => ({ t: toMs(p && p.t), y: num(p && p.y) }))
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.y));
  const n = pts.length;
  if (n < 3) return { slopePerDay: 0, r2: 0, n, tStat: 0, fittedEnd: n ? pts[n - 1].y : null };
  const t0 = pts[0].t;
  const xs = pts.map((p) => (p.t - t0) / DAY_MS);
  const meanX = xs.reduce((s, v) => s + v, 0) / n;
  const meanY = pts.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0; let sxy = 0; let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX; const dy = pts[i].y - meanY;
    sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
  }
  const lastX = xs[n - 1];
  if (sxx === 0) return { slopePerDay: 0, r2: 0, n, tStat: 0, fittedEnd: meanY };
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const sse = Math.max(0, syy - slope * sxy);
  const r2 = syy === 0 ? 0 : Math.min(1, Math.max(0, (slope * sxy) / syy));
  let tStat;
  if (slope === 0) tStat = 0;
  else if (sse === 0 || sse / Math.max(syy, 1e-300) < 1e-12) tStat = slope > 0 ? Infinity : -Infinity;
  else tStat = slope / Math.sqrt(sse / (n - 2) / sxx);
  return { slopePerDay: slope, r2, n, tStat, fittedEnd: intercept + slope * lastX };
}

/** Days until `threshold` at the given slope. 0 if already there, null if never (flat/falling/invalid). */
export function timeToThreshold(currentValue, slopePerDay, threshold) {
  const c = num(currentValue); const s = num(slopePerDay); const th = num(threshold);
  if (!Number.isFinite(c) || !Number.isFinite(s) || !Number.isFinite(th)) return null;
  if (c >= th) return 0;
  if (s <= 0) return null;
  return (th - c) / s;
}

/** Hour-of-week 0..167 in Pacific wall-clock (Sunday 00:00 = 0). DST-correct via timezoneService. */
export function hourOfWeek(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const { dayOfWeek, timeString } = timezoneService.getBusinessDayAndTime(d);
  const hour = parseInt(timeString.slice(0, 2), 10);
  if (!Number.isInteger(dayOfWeek) || !Number.isInteger(hour)) return null;
  return dayOfWeek * 24 + hour;
}

/**
 * Pick the baseline for a bucket. `baselines` is a Map or plain object keyed by bucket
 * (-1 = global) with {median, mad, sample_count}. Falls back to the global bucket when the
 * seasonal one is missing or has fewer than minBucketSamples; null when neither qualifies.
 */
export function selectBaseline(baselines, bucket, cfg = {}) {
  const c = mergeConfig(cfg);
  const get = (k) => {
    const b = baselines instanceof Map ? baselines.get(k) : (baselines || {})[k];
    if (!b) return null;
    const med = num(b.median); const madV = num(b.mad); const n = Number(b.sample_count);
    if (!Number.isFinite(med) || !Number.isFinite(madV) || !Number.isFinite(n)) return null;
    return { median: med, mad: madV, sample_count: n };
  };
  const seasonal = bucket === null || bucket === undefined || bucket === GLOBAL_BUCKET ? null : get(bucket);
  if (seasonal && seasonal.sample_count >= c.minBucketSamples) return { ...seasonal, bucket, source: 'seasonal' };
  const global = get(GLOBAL_BUCKET);
  if (global && global.sample_count >= c.minGlobalSamples) return { ...global, bucket: GLOBAL_BUCKET, source: 'global' };
  return null;
}

const r1 = (v) => Math.round(v * 10) / 10;

/**
 * Evaluate one instantaneous sample. fire=true means the condition holds NOW; the caller applies
 * the sustainedMinutes window (nextAnomalyState). Returns null for an unsupported metric or a
 * non-finite value; baseline may be null (then only the hard threshold can fire).
 * Rules: high side only; z >= sigmaWarn AND value >= floor AND value - median >= minDelta;
 * critical when z >= sigmaCritical AND value >= hard; value >= hard is critical regardless of z.
 */
export function evaluateDeviation(metric, value, baseline, cfg = {}) {
  const c = mergeConfig(cfg);
  const m = c.metrics[metric];
  const v = num(value);
  if (!m || !Number.isFinite(v)) return null;
  const hasBase = baseline && Number.isFinite(num(baseline.median)) && Number.isFinite(num(baseline.mad));
  const z = hasBase ? robustZ(v, baseline.median, baseline.mad, { minScale: m.minScale, madFloor: c.madFloor }) : null;
  const delta = hasBase ? v - Number(baseline.median) : null;
  const details = { metric, value: v, z: z === null ? null : r1(z), median: hasBase ? Number(baseline.median) : null,
    mad: hasBase ? Number(baseline.mad) : null, delta: delta === null ? null : r1(delta), floor: m.floor, hard: m.hard,
    baselineSource: baseline && baseline.source ? baseline.source : null };

  if (v >= m.hard) {
    return { fire: true, severity: 'critical',
      reason: `${m.label} is at ${r1(v)}%, at or above the ${m.hard}% critical limit`, details };
  }
  if (z !== null && z >= c.sigmaWarn && v >= m.floor && delta >= m.minDelta) {
    const critical = z >= c.sigmaCritical && v >= m.hard;
    return { fire: true, severity: critical ? 'critical' : 'warning',
      reason: `${m.label} is at ${r1(v)}%, unusually high for this time (typical ${r1(details.median)}%, ${r1(z)} robust deviations above)`,
      details };
  }
  return { fire: false, severity: null, reason: `${m.label} within normal range`, details };
}

/** Mean-downsample [{t,y}] into fixed buckets; output sorted by time, t = bucket start ms. */
export function downsample(points, bucketMs) {
  const acc = new Map();
  for (const p of Array.isArray(points) ? points : []) {
    const t = toMs(p && p.t); const y = num(p && p.y);
    if (!Number.isFinite(t) || !Number.isFinite(y) || !(bucketMs > 0)) continue;
    const k = Math.floor(t / bucketMs) * bucketMs;
    const a = acc.get(k) || { s: 0, n: 0 };
    a.s += y; a.n += 1; acc.set(k, a);
  }
  return [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([t, a]) => ({ t, y: a.s / a.n }));
}

/**
 * Evaluate a trailing-window series (already 5-minute downsampled) for a rising trend.
 * Fires only if slopePerDay > 0, r2 >= minR2, tStat >= minT, n >= minPoints, and the projected
 * time to the target is within warnDays (critical within critDays). Never fires on flat/falling.
 */
export function evaluateTrend(metric, series, cfg = {}) {
  const c = mergeConfig(cfg);
  const m = c.metrics[metric];
  if (!m || !c.trend.metrics.includes(metric) || !Array.isArray(series)) return null;
  const fit = linearTrend(series);
  const t = c.trend;
  const details = { metric, n: fit.n, slopePerDay: fit.slopePerDay, r2: fit.r2, tStat: fit.tStat,
    current: fit.fittedEnd, target: t.target, etaDays: null };
  const no = (reason) => ({ fire: false, severity: null, reason, details });
  if (fit.n < t.minPoints) return no(`not enough data (${fit.n} < ${t.minPoints} points)`);
  if (!(fit.slopePerDay > 0)) return no('not rising');
  if (!(fit.r2 >= t.minR2)) return no(`trend too noisy (r2 ${fit.r2.toFixed(2)})`);
  if (!(fit.tStat >= t.minT)) return no(`trend not significant (t ${Number(fit.tStat).toFixed(1)})`);
  const eta = timeToThreshold(fit.fittedEnd, fit.slopePerDay, t.target);
  details.etaDays = eta;
  if (eta === null) return no('not rising');
  if (eta > t.warnDays) return no(`projected to reach ${t.target}% in ${Math.round(eta)} days, beyond the ${t.warnDays}-day horizon`);
  const severity = eta <= t.critDays ? 'critical' : 'warning';
  const when = eta <= 0 ? 'already at' : `projected to reach ${t.target}% in ${Math.max(1, Math.round(eta))} day${Math.max(1, Math.round(eta)) === 1 ? '' : 's'}`;
  const text = eta <= 0
    ? `${m.label} is rising ${r1(fit.slopePerDay)} pts/day and is already at ${t.target}%`
    : `${m.label} is rising ${r1(fit.slopePerDay)} pts/day, ${when}`;
  return { fire: true, severity, reason: text, details };
}
