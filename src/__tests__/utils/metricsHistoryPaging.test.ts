import {
  mergeMetricSeries,
  computeChunkHours,
  shouldLoadOlder,
  nextChunkRequest,
  isHistoryExhausted,
  resolveViewport,
  viewportToPercent,
  percentToViewport,
  applyWindowWidth,
  hoursToMs,
  MIN_CHUNK_HOURS,
  MAX_CHUNK_HOURS,
} from '../../utils/metricsHistoryPaging';

const row = (iso: string, v = 1) => ({ collected_at: iso, v });
const H = 3600 * 1000;

describe('mergeMetricSeries', () => {
  it('prepends older rows in ascending order', () => {
    const merged = mergeMetricSeries([row('2026-12-01T00:00:00Z'), row('2026-12-01T01:00:00Z')], [row('2026-12-02T00:00:00Z')]);
    expect(merged.map(r => r.collected_at)).toEqual([
      '2026-12-01T00:00:00Z', '2026-12-01T01:00:00Z', '2026-12-02T00:00:00Z',
    ]);
  });

  it('de-duplicates by instant (different string formats) and lets current win', () => {
    const merged = mergeMetricSeries([row('2026-12-02T00:00:00Z', 1)], [row('2026-12-02T00:00:00.000Z', 2)]);
    expect(merged).toHaveLength(1);
    expect(merged[0].v).toBe(2);
  });

  it('returns current untouched when there is nothing older', () => {
    const cur = [row('2026-12-02T00:00:00Z')];
    expect(mergeMetricSeries([], cur)).toBe(cur);
  });

  it('sorts overlapping/out-of-order input and drops unparseable timestamps', () => {
    const merged = mergeMetricSeries([row('2026-12-02T00:00:00Z'), row('garbage')], [row('2026-12-01T00:00:00Z')]);
    expect(merged.map(r => r.collected_at)).toEqual(['2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z']);
  });
});

describe('chunk size', () => {
  it('is about 2x the window, bounded', () => {
    expect(computeChunkHours(168)).toBe(336);
    expect(computeChunkHours(48)).toBe(96);
    expect(computeChunkHours(1)).toBe(MIN_CHUNK_HOURS);
    expect(computeChunkHours(100000)).toBe(MAX_CHUNK_HOURS);
  });

  it('builds the next request from the coverage start', () => {
    const req = nextChunkRequest(Date.parse('2026-12-01T00:00:00Z'), 168);
    expect(req).toEqual({ before: '2026-12-01T00:00:00.000Z', hours: 336 });
  });
});

describe('shouldLoadOlder (trigger threshold + stop conditions)', () => {
  const base = {
    viewStartMs: 100 * H, coverageStartMs: 0, windowMs: 48 * H,
    earliestAvailableMs: null, isLoading: false, exhausted: false,
  };

  it('does not load while the left edge is far from the boundary', () => {
    expect(shouldLoadOlder(base)).toBe(false);
  });

  it('loads when the left edge is within half a window of the boundary', () => {
    expect(shouldLoadOlder({ ...base, viewStartMs: 23 * H })).toBe(true);
    expect(shouldLoadOlder({ ...base, viewStartMs: 24 * H })).toBe(false);
  });

  it('loads when the view extends past the loaded data', () => {
    expect(shouldLoadOlder({ ...base, viewStartMs: -5 * H })).toBe(true);
  });

  it('does not overlap requests', () => {
    expect(shouldLoadOlder({ ...base, viewStartMs: 1 * H, isLoading: true })).toBe(false);
  });

  it('stops when exhausted or the earliest available point is already covered', () => {
    expect(shouldLoadOlder({ ...base, viewStartMs: 1 * H, exhausted: true })).toBe(false);
    expect(shouldLoadOlder({ ...base, viewStartMs: 1 * H, earliestAvailableMs: 0 })).toBe(false);
    expect(shouldLoadOlder({ ...base, viewStartMs: 1 * H, earliestAvailableMs: -10 * H })).toBe(true);
  });

  it('does nothing without a coverage start (no initial data yet)', () => {
    expect(shouldLoadOlder({ ...base, coverageStartMs: null, viewStartMs: 0 })).toBe(false);
  });
});

describe('isHistoryExhausted', () => {
  const before = Date.parse('2026-12-01T00:00:00Z');
  it('is true when the chunk reached the first sample', () => {
    expect(isHistoryExhausted('2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', before)).toBe(true);
  });
  it('is true when the device has no data at all', () => {
    expect(isHistoryExhausted(null, '2026-11-01T00:00:00Z', before)).toBe(true);
  });
  it('is false when older data remains, even if this chunk was empty (offline gap)', () => {
    expect(isHistoryExhausted('2026-04-01T00:00:00Z', '2026-11-01T00:00:00Z', before)).toBe(false);
  });
  it('is true when a chunk made no progress (loop guard)', () => {
    expect(isHistoryExhausted('2026-04-01T00:00:00Z', '2026-12-01T00:00:00Z', before)).toBe(true);
  });
});

describe('viewport', () => {
  const first = Date.parse('2026-11-01T00:00:00Z');
  const last = Date.parse('2026-12-01T00:00:00Z');

  it('defaults to the newest window and follows live data', () => {
    const vp = resolveViewport(null, hoursToMs(48), first, last);
    expect(vp).toEqual({ startMs: last - 48 * H, endMs: last, follow: true });
    // data grows: still anchored to the newest point with the same width
    const grown = resolveViewport(vp, hoursToMs(48), first, last + H);
    expect(grown.endMs).toBe(last + H);
    expect(grown.endMs - grown.startMs).toBe(48 * H);
  });

  it('keeps a panned viewport stable in absolute time when older data is prepended', () => {
    const vp = { startMs: Date.parse('2026-11-10T00:00:00Z'), endMs: Date.parse('2026-11-17T00:00:00Z'), follow: false };
    const before = viewportToPercent(vp, first, last);
    const newFirst = first - 14 * 24 * H;
    const after = viewportToPercent(vp, newFirst, last);
    expect(after[0]).toBeGreaterThan(before[0]);
    // the percent maps back to the very same instants
    const roundTrip = percentToViewport(after[0], after[1], newFirst, last);
    expect(roundTrip.startMs).toBeCloseTo(vp.startMs, -2);
    expect(roundTrip.endMs).toBeCloseTo(vp.endMs, -2);
  });

  it('flags follow when the right edge is at the newest point', () => {
    expect(percentToViewport(40, 100, first, last).follow).toBe(true);
    expect(percentToViewport(40, 80, first, last).follow).toBe(false);
  });

  it('clamps percentages to 0..100 and handles a degenerate extent', () => {
    expect(viewportToPercent({ startMs: first - 10 * H, endMs: last, follow: true }, first, last)).toEqual([0, 100]);
    expect(viewportToPercent({ startMs: 0, endMs: 1, follow: false }, 5, 5)).toEqual([0, 100]);
  });

  it('window button keeps the right edge and sets the width (live edge)', () => {
    const vp = applyWindowWidth(null, hoursToMs(168), last);
    expect(vp).toEqual({ startMs: last - 168 * H, endMs: last, follow: true });
  });

  it('window button keeps a panned right edge', () => {
    const panned = { startMs: last - 400 * H, endMs: last - 300 * H, follow: false };
    const vp = applyWindowWidth(panned, hoursToMs(168), last);
    expect(vp.endMs).toBe(last - 300 * H);
    expect(vp.startMs).toBe(last - 300 * H - 168 * H);
    expect(vp.follow).toBe(false);
  });
});
