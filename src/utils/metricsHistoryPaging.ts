/**
 * Pure logic for the metrics chart "scroll back in time" paging.
 * No React / network here so every decision is unit-testable.
 *
 * Seams: older chunks are coarser than newer data (server picks the bucket from the
 * requested span). Indicators are computed on the MERGED series (see useChartData),
 * so values near a resolution seam mix sample spacings; this is a known, documented
 * limitation (the series is still strictly time-ordered and de-duplicated).
 */

export const MIN_CHUNK_HOURS = 24;
export const MAX_CHUNK_HOURS = 24 * 90;
/** Load the next chunk when the visible left edge is within this fraction of a window from the oldest loaded point. */
export const LOAD_TRIGGER_WINDOW_FRACTION = 0.5;
export const LOAD_DEBOUNCE_MS = 250;

const HOUR_MS = 3600 * 1000;

export interface TimedRow { collected_at: string }

const toMs = (iso: string): number => new Date(iso).getTime();

/** Merge two series by timestamp; `current` wins on a tie. Result is ascending and unique. */
export function mergeMetricSeries<T extends TimedRow>(older: readonly T[], current: readonly T[]): T[] {
  if (older.length === 0) return current as T[];
  const byTs = new Map<number, T>();
  for (const row of older) {
    const ms = toMs(row.collected_at);
    if (Number.isFinite(ms)) byTs.set(ms, row);
  }
  for (const row of current) {
    const ms = toMs(row.collected_at);
    if (Number.isFinite(ms)) byTs.set(ms, row);
  }
  return Array.from(byTs.entries()).sort((a, b) => a[0] - b[0]).map(([, row]) => row);
}

/** About 2x the visible window, bounded. */
export function computeChunkHours(windowHours: number): number {
  const wanted = Math.round(windowHours * 2);
  return Math.max(MIN_CHUNK_HOURS, Math.min(MAX_CHUNK_HOURS, wanted));
}

export interface LoadDecisionInput {
  viewStartMs: number;
  coverageStartMs: number | null;
  windowMs: number;
  earliestAvailableMs: number | null;
  isLoading: boolean;
  exhausted: boolean;
}

/** Should the next older chunk be requested now? */
export function shouldLoadOlder(i: LoadDecisionInput): boolean {
  if (i.isLoading || i.exhausted) return false;
  if (i.coverageStartMs === null || !Number.isFinite(i.coverageStartMs)) return false;
  if (i.earliestAvailableMs !== null && i.coverageStartMs <= i.earliestAvailableMs) return false;
  return i.viewStartMs - i.coverageStartMs < i.windowMs * LOAD_TRIGGER_WINDOW_FRACTION;
}

export interface ChunkRequest { before: string; hours: number }

/** Next request: everything just older than the covered range. */
export function nextChunkRequest(coverageStartMs: number, windowHours: number): ChunkRequest {
  return { before: new Date(coverageStartMs).toISOString(), hours: computeChunkHours(windowHours) };
}

/**
 * After a chunk arrives: is there nothing older to fetch? True when the chunk's (clamped) start
 * reached the device's first sample, there is no data at all, or the chunk made no progress
 * (guards against an infinite loop). A chunk with ZERO rows is NOT exhaustion: the device may
 * simply have been offline for longer than one chunk, so we keep stepping back.
 */
export function isHistoryExhausted(
  earliestAvailableIso: string | null,
  chunkFromIso: string,
  requestedBeforeMs: number
): boolean {
  if (earliestAvailableIso === null) return true;
  const earliestMs = toMs(earliestAvailableIso);
  const fromMs = toMs(chunkFromIso);
  if (!Number.isFinite(earliestMs) || !Number.isFinite(fromMs)) return true;
  if (fromMs <= earliestMs) return true;
  return fromMs >= requestedBeforeMs;
}

// ---------------------------------------------------------------------------
// Viewport (visible time window), kept in absolute time so it survives prepends.
// ---------------------------------------------------------------------------

export interface Viewport {
  startMs: number;
  endMs: number;
  /** True while the right edge sits on the newest point: it keeps following live data. */
  follow: boolean;
}

const FOLLOW_EDGE_PERCENT = 99.5;

/** Concrete viewport for the current data extent. A null viewport = newest `windowMs`. */
export function resolveViewport(vp: Viewport | null, windowMs: number, firstMs: number, lastMs: number): Viewport {
  if (!vp) return { startMs: lastMs - windowMs, endMs: lastMs, follow: true };
  if (vp.follow) return { startMs: lastMs - (vp.endMs - vp.startMs), endMs: lastMs, follow: true };
  return vp;
}

/** Viewport as ECharts dataZoom percentages over the [firstMs, lastMs] time axis (clamped to 0..100). */
export function viewportToPercent(vp: Viewport, firstMs: number, lastMs: number): [number, number] {
  const extent = lastMs - firstMs;
  if (!(extent > 0)) return [0, 100];
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  return [clamp(((vp.startMs - firstMs) / extent) * 100), clamp(((vp.endMs - firstMs) / extent) * 100)];
}

/** dataZoom event percentages -> absolute viewport. */
export function percentToViewport(startPct: number, endPct: number, firstMs: number, lastMs: number): Viewport {
  const extent = lastMs - firstMs;
  return {
    startMs: firstMs + (startPct / 100) * extent,
    endMs: firstMs + (endPct / 100) * extent,
    follow: endPct >= FOLLOW_EDGE_PERCENT,
  };
}

/** A toolbar window change keeps the right edge and sets the width. */
export function applyWindowWidth(vp: Viewport | null, windowMs: number, lastMs: number): Viewport {
  const endMs = vp && !vp.follow ? vp.endMs : lastMs;
  return { startMs: endMs - windowMs, endMs, follow: !vp || vp.follow };
}

export const hoursToMs = (hours: number): number => hours * HOUR_MS;
