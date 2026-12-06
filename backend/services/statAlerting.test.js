// Pure-library tests for statAlerting.js (fixed instants, deterministic fixtures).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  median, mad, robustZ, linearTrend, timeToThreshold, hourOfWeek, selectBaseline, evaluateDeviation,
  evaluateTrend, downsample, mergeConfig, DEFAULT_CONFIG,
} from './statAlerting.js';

const STEP = 5 * 60 * 1000;
const T0 = Date.parse('2026-07-12T00:00:00Z');
// 288 five-minute points (24h); y rises `slopePerDay` from `start`, plus a small deterministic wiggle.
const series = (start, slopePerDay, { n = 288, wiggle = 0.05 } = {}) =>
  Array.from({ length: n }, (_, i) => ({ t: T0 + i * STEP, y: start + slopePerDay * ((i * STEP) / 86400000) + wiggle * Math.sin(i * 1.7) }));

test('median / mad basics, empty, NaN and null filtered', () => {
  assert.equal(median([1, 3, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median([1, null, NaN, undefined, 3]), 2);
  assert.equal(median(null), null);
  assert.ok(Math.abs(mad([1, 2, 3, 4, 100]) - 1.4826) < 1e-9);
  assert.equal(mad([5, 5, 5, 5]), 0);
  assert.equal(mad([]), null);
});

test('robustZ floors the scale: MAD=0 never explodes, min scale applies, bad input is null', () => {
  assert.equal(robustZ(52, 50, 0), 2);
  assert.equal(robustZ(52, 50, 0.1), 2);        // per-metric floor 1.0 beats a tiny MAD
  assert.equal(robustZ(56, 50, 3), 2);          // real MAD larger than the floor wins
  assert.ok(Number.isFinite(robustZ(51, 50, 0, { minScale: 0 })));
  assert.equal(robustZ(NaN, 50, 1), null);
  assert.equal(robustZ(5, null, 1), null);
  assert.equal(robustZ(40, 50, 2) < 0, true);
});

test('linearTrend: perfect line, flat, negative, tiny input, NaN filtered', () => {
  const line = Array.from({ length: 24 }, (_, i) => ({ t: T0 + i * 3600000, y: 2 * (i / 24) }));
  const f = linearTrend(line);
  assert.ok(Math.abs(f.slopePerDay - 2) < 1e-9); assert.ok(Math.abs(f.r2 - 1) < 1e-9); assert.equal(f.tStat, Infinity);
  const flat = linearTrend(Array.from({ length: 50 }, (_, i) => ({ t: T0 + i * STEP, y: 10 })));
  assert.deepEqual([flat.slopePerDay, flat.r2, flat.tStat], [0, 0, 0]);
  assert.ok(linearTrend(series(50, -3)).slopePerDay < -2.9);
  assert.equal(linearTrend([{ t: T0, y: 1 }]).n, 1);
  assert.equal(linearTrend([{ t: T0, y: NaN }, { t: T0 + 1, y: null }, null]).n, 0);
  const r = linearTrend(series(60, 1.8));
  assert.ok(Math.abs(r.slopePerDay - 1.8) < 0.05 && r.r2 > 0.99 && r.tStat > 50);
});

test('timeToThreshold', () => {
  assert.equal(timeToThreshold(50, 1, 95), 45);
  assert.equal(timeToThreshold(96, 1, 95), 0);      // already past
  assert.equal(timeToThreshold(96, -1, 95), 0);
  assert.equal(timeToThreshold(50, 0, 95), null);
  assert.equal(timeToThreshold(50, -1, 95), null);
  assert.equal(timeToThreshold(NaN, 1, 95), null);
  assert.equal(timeToThreshold(50, null, 95), null);
});

test('hourOfWeek is Pacific wall-clock and DST-correct (2026-03-08 spring forward, 2026-11-01 fall back)', () => {
  assert.equal(hourOfWeek(new Date('2026-02-08T08:30:00Z')), 0);   // 00:30 PST Sunday
  assert.equal(hourOfWeek(new Date('2026-07-12T07:30:00Z')), 0);   // 00:30 PDT Sunday
  assert.equal(hourOfWeek(new Date('2026-03-08T09:30:00Z')), 1);   // 01:30 PST (before the jump)
  assert.equal(hourOfWeek(new Date('2026-03-08T10:30:00Z')), 3);   // 03:30 PDT (02:00 never happened)
  assert.equal(hourOfWeek(new Date('2026-11-01T08:30:00Z')), 1);   // 01:30 PDT
  assert.equal(hourOfWeek(new Date('2026-11-01T09:30:00Z')), 1);   // 01:30 PST again (repeated hour)
  assert.equal(hourOfWeek(new Date('2026-11-01T10:00:00Z')), 2);   // 02:00 PST
  assert.equal(hourOfWeek(new Date('2026-02-08T07:59:59Z')), 167); // Sat 23:59 PST
  assert.equal(hourOfWeek(new Date('garbage')), null);
});

test('selectBaseline: seasonal when enough samples, else global, else null; Map and object accepted', () => {
  const g = { median: 30, mad: 2, sample_count: 5000 };
  const b = { median: 55, mad: 4, sample_count: 100 };
  assert.deepEqual(selectBaseline({ [-1]: g, 10: b }, 10), { ...b, bucket: 10, source: 'seasonal' });
  assert.equal(selectBaseline({ [-1]: g, 10: { ...b, sample_count: 99 } }, 10).source, 'global');
  assert.equal(selectBaseline(new Map([[-1, g]]), 77).source, 'global');
  assert.equal(selectBaseline({ [-1]: g }, -1).bucket, -1);
  assert.equal(selectBaseline({ [-1]: { ...g, sample_count: 999 } }, 10), null);
  assert.equal(selectBaseline({}, 10), null);
  assert.equal(selectBaseline({ 10: { median: 'x', mad: 1, sample_count: 500 } }, 10), null);
});

test('evaluateDeviation: fires only when z, floor and min delta all hold (CPU)', () => {
  const base = { median: 20, mad: 3 };
  const ok = evaluateDeviation('cpu_percent', 70, base);
  assert.equal(ok.fire, true); assert.equal(ok.severity, 'warning');
  assert.equal(evaluateDeviation('cpu_percent', 58, base).fire, false);          // huge z, below floor 60
  assert.equal(evaluateDeviation('cpu_percent', 64, { median: 50, mad: 0 }).fire, false); // delta 14 < 15
  assert.equal(evaluateDeviation('cpu_percent', 66, { median: 50, mad: 0 }).fire, true);  // MAD=0 handled
  assert.equal(evaluateDeviation('cpu_percent', 85, base).severity, 'warning');  // z>=4 but < hard 95
});

test('evaluateDeviation: memory and disk combos', () => {
  assert.equal(evaluateDeviation('memory_percent', 72, { median: 60, mad: 1 }).fire, true);
  assert.equal(evaluateDeviation('memory_percent', 69, { median: 60, mad: 1 }).fire, false);   // below floor 70
  assert.equal(evaluateDeviation('memory_percent', 71, { median: 65, mad: 1 }).fire, false);   // delta 6 < 10
  assert.equal(evaluateDeviation('disk_percent', 76, { median: 70, mad: 0.5 }).fire, true);
  assert.equal(evaluateDeviation('disk_percent', 74, { median: 70, mad: 0.5 }).fire, false);   // below floor 75
  assert.equal(evaluateDeviation('disk_percent', 76, { median: 74, mad: 0.5 }).fire, false);   // delta 2 < 3
});

test('evaluateDeviation: high side only; low values and drops never fire', () => {
  assert.equal(evaluateDeviation('cpu_percent', 5, { median: 50, mad: 2 }).fire, false);
  assert.equal(evaluateDeviation('memory_percent', 1, { median: 90, mad: 1 }).fire, false);
  assert.equal(evaluateDeviation('disk_percent', 10, { median: 80, mad: 1 }).fire, false);
});

test('evaluateDeviation: hard thresholds are critical regardless of z or baseline', () => {
  for (const [metric, v] of [['disk_percent', 90], ['memory_percent', 95], ['cpu_percent', 95]]) {
    const e = evaluateDeviation(metric, v, { median: v, mad: 10 });   // z = 0, yet critical
    assert.equal(e.fire, true, metric); assert.equal(e.severity, 'critical', metric);
    assert.equal(evaluateDeviation(metric, v, null).severity, 'critical', `${metric} no baseline`);
  }
  assert.equal(evaluateDeviation('disk_percent', 89.9, { median: 89, mad: 5 }).fire, false);
});

test('evaluateDeviation: no baseline, bad value, unsupported metric, custom sigma', () => {
  assert.equal(evaluateDeviation('cpu_percent', 50, null).fire, false);
  assert.equal(evaluateDeviation('cpu_percent', NaN, { median: 1, mad: 1 }), null);
  assert.equal(evaluateDeviation('cpu_percent', null, { median: 1, mad: 1 }), null);
  assert.equal(evaluateDeviation('load_average_1m', 5, { median: 1, mad: 1 }), null);
  assert.equal(evaluateDeviation('cpu_percent', 70, { median: 20, mad: 3 }, { sigmaWarn: 20 }).fire, false); // z 16.7 < 20
});

test('downsample averages into 5 minute buckets', () => {
  const pts = [0, 60000, 120000, 300000].map((t, i) => ({ t: T0 + t, y: [10, 20, 30, 40][i] }));
  assert.deepEqual(downsample(pts, STEP), [{ t: T0, y: 20 }, { t: T0 + STEP, y: 40 }]);
  assert.deepEqual(downsample(null, STEP), []);
});

test('trend: Fedora-style flat disk with tiny wiggles fires NOTHING (deviation and trend)', () => {
  const flat = series(10, 0, { wiggle: 0.1 });
  const t = evaluateTrend('disk_percent', flat);
  assert.equal(t.fire, false);
  for (const p of flat) assert.equal(evaluateDeviation('disk_percent', p.y, { median: 10, mad: 0.1 }).fire, false);
  const noGrowth = evaluateTrend('memory_percent', series(40, 0, { wiggle: 0.2 }));
  assert.equal(noGrowth.fire, false);
});

test('trend: disk rising 1.8 pts/day from 60 is a real trend but ETA ~18.5 days is beyond the 14-day horizon (no alert)', () => {
  const t = evaluateTrend('disk_percent', series(60, 1.8));
  assert.equal(t.fire, false);
  assert.ok(t.details.etaDays > 18 && t.details.etaDays < 19, `eta ${t.details.etaDays}`);
  assert.ok(t.details.r2 > 0.99 && t.details.tStat > 3);
  assert.match(t.reason, /beyond the 14-day horizon/);
});

test('trend: warning text matches the spec example, critical within 3 days', () => {
  const w = evaluateTrend('disk_percent', series(77, 1.8));
  assert.equal(w.fire, true); assert.equal(w.severity, 'warning');
  assert.equal(w.reason, 'Disk is rising 1.8 pts/day, projected to reach 95% in 9 days');
  const c = evaluateTrend('disk_percent', series(88, 1.8));
  assert.equal(c.fire, true); assert.equal(c.severity, 'critical');
  assert.ok(c.details.etaDays <= 3);
});

test('trend: guards (negative slope, low r2, too few points, already past target, unsupported metric)', () => {
  assert.equal(evaluateTrend('disk_percent', series(90, -1.8)).fire, false);
  assert.equal(evaluateTrend('disk_percent', series(90, -1.8)).reason, 'not rising');
  const noisy = Array.from({ length: 288 }, (_, i) => ({ t: T0 + i * STEP, y: 70 + 0.02 * i + (i % 2 ? 5 : -5) }));
  const n = evaluateTrend('disk_percent', noisy);
  assert.equal(n.fire, false); assert.match(n.reason, /too noisy/);
  assert.equal(evaluateTrend('disk_percent', series(77, 1.8, { n: 149 })).fire, false);
  assert.equal(evaluateTrend('disk_percent', series(77, 1.8, { n: 150 })).fire, true); // boundary: exactly minPoints is enough
  const past = evaluateTrend('disk_percent', series(94.2, 1.8));
  assert.equal(past.fire, true); assert.equal(past.severity, 'critical'); assert.equal(past.details.etaDays, 0);
  assert.match(past.reason, /already at 95%/);
  assert.equal(evaluateTrend('cpu_percent', series(50, 5)), null);
  assert.equal(evaluateTrend('disk_percent', null), null);
});

test('mergeConfig fills defaults and does not mutate them', () => {
  const m = mergeConfig({ sigmaWarn: 5, metrics: { cpu_percent: { floor: 80 } }, trend: { warnDays: 7 } });
  assert.equal(m.sigmaWarn, 5); assert.equal(m.metrics.cpu_percent.floor, 80); assert.equal(m.metrics.cpu_percent.hard, 95);
  assert.equal(m.trend.warnDays, 7); assert.equal(m.trend.minPoints, 150);
  assert.equal(DEFAULT_CONFIG.metrics.cpu_percent.floor, 60);
});
