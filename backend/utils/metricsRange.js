/**
 * Pure helpers for the absolute-range mode of
 * GET /api/agents/:agent_id/metrics/history (chart "scroll back in time").
 *
 * Range mode is requested with any of `from`, `to`, `before` (ISO-8601 instants).
 *   to   (alias: before)  exclusive upper bound, default = now
 *   from                  inclusive lower bound
 *   hours                 span ending at `to` when `from` is absent (default 168)
 * Aggregation is chosen from the REQUESTED SPAN, never from the position in time.
 */

export const MAX_RANGE_HOURS = 24 * 365;   // one request never spans more than a year
export const MAX_RANGE_POINTS = 5000;      // hard cap on rows returned per request
export const DEFAULT_RANGE_HOURS = 168;

// Ladder of bucket sizes. All divide each other, so date_bin() buckets (origin
// 2000-01-01) from different chunks line up at seams.
const BUCKET_LADDER = [
  { seconds: 0, interval: null },                // raw 1-minute samples
  { seconds: 300, interval: '5 minutes' },
  { seconds: 900, interval: '15 minutes' },
  { seconds: 3600, interval: '1 hour' },
  { seconds: 14400, interval: '4 hours' },
];

const ISO_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?)?(Z|[+-]\d{2}:?\d{2})?$/;

export function isRangeRequest(q) {
  return q.from !== undefined || q.to !== undefined || q.before !== undefined;
}

function parseInstant(value, name) {
  if (typeof value !== 'string' || !ISO_RE.test(value.trim())) {
    return { error: `Invalid '${name}': expected an ISO-8601 timestamp` };
  }
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms)) return { error: `Invalid '${name}': unparseable timestamp` };
  return { ms };
}

/** Span (hours) -> bucket choice. 1-24h raw, <=7d 5m, <=14d 15m, <=90d 1h, else 4h. */
export function chooseBucketForSpan(spanHours) {
  let idx;
  if (spanHours <= 24) idx = 0;
  else if (spanHours <= 168) idx = 1;
  else if (spanHours <= 336) idx = 2;
  else if (spanHours <= 2160) idx = 3;
  else idx = 4;
  // Guarantee the per-request point cap by stepping coarser if needed.
  const pointsFor = (i) => (BUCKET_LADDER[i].seconds === 0 ? spanHours * 60 : (spanHours * 3600) / BUCKET_LADDER[i].seconds);
  while (idx < BUCKET_LADDER.length - 1 && pointsFor(idx) > MAX_RANGE_POINTS) idx++;
  const b = BUCKET_LADDER[idx];
  return { interval: b.interval, bucketSeconds: b.seconds === 0 ? 60 : b.seconds, raw: b.interval === null };
}

/**
 * Validate query params. Returns { error } or { fromMs, toMs, spanHours }.
 * `nowMs` is injectable for tests.
 */
export function parseRangeParams(q, nowMs = Date.now()) {
  let toMs = nowMs;
  const toRaw = q.to !== undefined ? q.to : q.before;
  if (q.to !== undefined && q.before !== undefined) {
    return { error: "Use either 'to' or 'before', not both" };
  }
  if (toRaw !== undefined) {
    const p = parseInstant(toRaw, q.to !== undefined ? 'to' : 'before');
    if (p.error) return p;
    toMs = p.ms;
  }

  let fromMs;
  if (q.from !== undefined) {
    if (q.hours !== undefined) return { error: "Use either 'from' or 'hours', not both" };
    const p = parseInstant(q.from, 'from');
    if (p.error) return p;
    fromMs = p.ms;
  } else {
    const hoursRaw = q.hours === undefined ? DEFAULT_RANGE_HOURS : q.hours;
    if (typeof hoursRaw !== 'string' && typeof hoursRaw !== 'number') return { error: "Invalid 'hours'" };
    if (!/^\d{1,5}$/.test(String(hoursRaw))) return { error: "Invalid 'hours': expected a positive integer" };
    const h = Number(hoursRaw);
    if (h < 1 || h > MAX_RANGE_HOURS) return { error: `Invalid 'hours': must be between 1 and ${MAX_RANGE_HOURS}` };
    fromMs = toMs - h * 3600 * 1000;
  }

  if (fromMs >= toMs) return { error: "'from' must be earlier than 'to'" };
  const spanHours = (toMs - fromMs) / 3600000;
  if (spanHours > MAX_RANGE_HOURS) return { error: `Requested span exceeds ${MAX_RANGE_HOURS} hours` };
  return { fromMs, toMs, spanHours };
}
