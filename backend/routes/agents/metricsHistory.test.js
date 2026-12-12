import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMetricsHistoryHandler } from './metricsHistory.js';
import {
  parseRangeParams,
  chooseBucketForSpan,
  MAX_RANGE_HOURS,
  MAX_RANGE_POINTS,
} from '../../utils/metricsRange.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const silentLogger = { debug() {}, error() {}, warn() {}, info() {} };

// Fake db: records every call, answers by SQL shape.
function makeQuery({ accessRows = [{ business_id: 'b1' }], earliest = '2026-04-01T00:00:00Z', latest = '2026-12-06T11:59:00Z', rows = [] } = {}) {
  const calls = [];
  const fn = async (sql, params) => {
    calls.push({ sql, params });
    if (/FROM agent_devices/.test(sql)) return { rows: accessRows };
    if (/MIN\(collected_at\)/.test(sql)) return { rows: [{ earliest, latest }] };
    if (/ORDER BY collected_at DESC/.test(sql)) return { rows: [{ cpu_percent: 1 }] };
    return { rows };
  };
  fn.calls = calls;
  return fn;
}

function run(handlerQuery, { query = {}, user = { role: 'technician', business_id: null }, id = 'a1' } = {}) {
  const handler = createMetricsHistoryHandler({ query: handlerQuery, logger: silentLogger });
  const out = { status: 200, body: null };
  const res = {
    status(c) { out.status = c; return this; },
    json(b) { out.body = b; return this; },
  };
  return handler({ params: { agent_id: id }, query, user }, res).then(() => out);
}

// ---- pure helpers ----
test('chooseBucketForSpan picks resolution from the requested span', () => {
  assert.equal(chooseBucketForSpan(24).raw, true);
  assert.equal(chooseBucketForSpan(48).interval, '5 minutes');
  assert.equal(chooseBucketForSpan(168).interval, '5 minutes');
  assert.equal(chooseBucketForSpan(169).interval, '15 minutes');
  assert.equal(chooseBucketForSpan(336).interval, '15 minutes');
  assert.equal(chooseBucketForSpan(337).interval, '1 hour');
  assert.equal(chooseBucketForSpan(2160).interval, '1 hour');
  assert.equal(chooseBucketForSpan(2161).interval, '4 hours');
  assert.equal(chooseBucketForSpan(MAX_RANGE_HOURS).bucketSeconds, 14400);
});

test('chooseBucketForSpan never exceeds the per-request point cap', () => {
  for (let h = 1; h <= MAX_RANGE_HOURS; h += 37) {
    const b = chooseBucketForSpan(h);
    const points = b.raw ? h * 60 : (h * 3600) / b.bucketSeconds;
    assert.ok(points <= MAX_RANGE_POINTS, `${h}h -> ${points} points`);
  }
});

test('parseRangeParams: valid forms', () => {
  const a = parseRangeParams({ before: '2026-12-01T00:00:00Z', hours: '48' }, NOW);
  assert.equal(a.toMs, Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(a.spanHours, 48);
  const b = parseRangeParams({ from: '2026-11-01T00:00:00Z', to: '2026-11-03T00:00:00Z' }, NOW);
  assert.equal(b.spanHours, 48);
  const c = parseRangeParams({ from: '2026-12-05T00:00:00Z' }, NOW);
  assert.equal(c.toMs, NOW);
});

test('parseRangeParams: rejects invalid input', () => {
  const bad = [
    { before: 'not-a-date' },
    { before: "2026-01-01'; DROP TABLE x;--" },
    { before: ['2026-01-01', '2026-01-02'] },
    { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' },
    { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
    { before: '2026-12-01T00:00:00Z', hours: '0' },
    { before: '2026-12-01T00:00:00Z', hours: '-5' },
    { before: '2026-12-01T00:00:00Z', hours: '1.5' },
    { before: '2026-12-01T00:00:00Z', hours: String(MAX_RANGE_HOURS + 1) },
    { from: '2025-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
    { from: '2026-11-01T00:00:00Z', hours: '5' },
    { to: '2026-11-01T00:00:00Z', before: '2026-11-01T00:00:00Z' },
  ];
  for (const q of bad) {
    assert.ok(parseRangeParams(q, NOW).error, `expected error for ${JSON.stringify(q)}`);
  }
});

// ---- handler: range mode ----
test('range mode: aggregation from span, parameterized, metadata present', async () => {
  const q = makeQuery({ rows: [{ collected_at: 'x', cpu_percent: 1 }] });
  const out = await run(q, { query: { before: '2026-12-01T00:00:00Z', hours: '720' } });
  assert.equal(out.status, 200);
  const d = out.body.data;
  assert.equal(d.aggregation_interval, '1 hour');
  assert.equal(d.bucket_seconds, 3600);
  assert.equal(d.earliest_available, '2026-04-01T00:00:00.000Z');
  assert.equal(d.latest_available, '2026-12-06T11:59:00.000Z');
  assert.equal(d.count, 1);
  const data = q.calls[q.calls.length - 1];
  assert.match(data.sql, /date_bin\('1 hour'/);
  assert.match(data.sql, /\$2::timestamptz/);
  assert.equal(data.params[3], MAX_RANGE_POINTS);
  assert.ok(!data.sql.includes('2026-12-01'), 'user input must not be interpolated');
});

test('range mode: <=24h span returns raw rows', async () => {
  const q = makeQuery();
  const out = await run(q, { query: { before: '2026-12-01T00:00:00Z', hours: '12' } });
  assert.equal(out.body.data.aggregation_interval, 'raw');
  assert.match(q.calls[q.calls.length - 1].sql, /SELECT \*/);
});

test('range mode: start is clamped to the earliest available sample', async () => {
  const q = makeQuery({ earliest: '2026-11-30T00:00:00Z' });
  const out = await run(q, { query: { before: '2026-12-01T00:00:00Z', hours: '720' } });
  assert.equal(out.body.data.range.from, '2026-11-30T00:00:00.000Z');
  // bucket still reflects the requested span, not the clamped one
  assert.equal(out.body.data.aggregation_interval, '1 hour');
});

test('range mode: window entirely before the data returns empty + metadata, no data query', async () => {
  const q = makeQuery({ earliest: '2026-11-30T00:00:00Z' });
  const out = await run(q, { query: { before: '2026-11-20T00:00:00Z', hours: '24' } });
  assert.equal(out.body.data.count, 0);
  assert.equal(out.body.data.earliest_available, '2026-11-30T00:00:00.000Z');
  assert.ok(!q.calls.some(c => /date_bin|SELECT \*\s+FROM agent_metrics/.test(c.sql)));
});

test('range mode: device with no data', async () => {
  const q = makeQuery({ earliest: null, latest: null });
  const out = await run(q, { query: { before: '2026-12-01T00:00:00Z' } });
  assert.equal(out.body.data.count, 0);
  assert.equal(out.body.data.earliest_available, null);
});

test('range mode: invalid parameters give 400 and never reach the data query', async () => {
  const q = makeQuery();
  const out = await run(q, { query: { before: "x'; DROP TABLE agent_metrics;--" } });
  assert.equal(out.status, 400);
  assert.equal(out.body.code, 'INVALID_RANGE');
  assert.ok(!q.calls.some(c => /agent_metrics/.test(c.sql)));
});

// ---- backward compatibility ----
test('legacy hours mode is unchanged (5-minute aggregation, latest_metric, old fields)', async () => {
  const q = makeQuery({ rows: [{ collected_at: 'x' }] });
  const out = await run(q, { query: { hours: '168' } });
  const d = out.body.data;
  assert.equal(d.aggregation_interval, '5 minutes');
  assert.equal(d.time_range_hours, 168);
  assert.deepEqual(d.latest_metric, { cpu_percent: 1 });
  assert.ok('payload_reduction_percent' in d);
  assert.ok(!('earliest_available' in d));
  assert.match(q.calls[1].sql, /NOW\(\) - INTERVAL '168 hours'/);
});

test('legacy hours mode: >168h uses 15 minutes, <=24h raw', async () => {
  assert.equal((await run(makeQuery(), { query: { hours: '720' } })).body.data.aggregation_interval, '15 minutes');
  assert.equal((await run(makeQuery(), { query: { hours: '24' } })).body.data.aggregation_interval, 'raw');
  assert.equal((await run(makeQuery(), { query: {} })).body.data.time_range_hours, 24);
});

// ---- authorization unchanged ----
test('client users are scoped by business_id, in range mode too', async () => {
  const q = makeQuery();
  await run(q, { user: { role: 'client', business_id: 'biz-9' }, query: { before: '2026-12-01T00:00:00Z' } });
  assert.match(q.calls[0].sql, /AND business_id = \$2/);
  assert.deepEqual(q.calls[0].params, ['a1', 'biz-9']);
});

test('employees are not business-scoped', async () => {
  const q = makeQuery();
  await run(q, { user: { role: 'technician' }, query: {} });
  assert.deepEqual(q.calls[0].params, ['a1']);
});

test('no access -> 404 before any metrics query, range mode included', async () => {
  const q = makeQuery({ accessRows: [] });
  const out = await run(q, { user: { role: 'client', business_id: 'other' }, query: { before: '2026-12-01T00:00:00Z' } });
  assert.equal(out.status, 404);
  assert.equal(out.body.code, 'AGENT_NOT_FOUND');
  assert.equal(q.calls.length, 1);
});

test('invalid range is rejected only after the access check (no probing of other tenants)', async () => {
  const q = makeQuery({ accessRows: [] });
  const out = await run(q, { query: { before: 'garbage' } });
  assert.equal(out.status, 404);
});

// ---- temperature history (the temperature charts read these from history rows) ----
const TEMPERATURE_COLUMNS = [
  'highest_temperature_c', 'cpu_temperature_c', 'gpu_temperature_c', 'motherboard_temperature_c',
];

for (const [mode, query] of [
  ['legacy 168h', { hours: '168' }],
  ['legacy 720h', { hours: '720' }],
  ['range', { before: '2026-12-01T00:00:00Z', hours: '720' }],
]) {
  test(`aggregated history (${mode}) keeps every temperature column`, async () => {
    const q = makeQuery();
    await run(q, { query });
    const data = q.calls.find(c => /date_bin/.test(c.sql));
    assert.ok(data, 'expected an aggregated query');
    for (const column of TEMPERATURE_COLUMNS) {
      assert.match(data.sql, new RegExp(`AS ${column}\\b`), `${column} missing`);
    }
  });
}
