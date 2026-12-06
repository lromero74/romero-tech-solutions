import { useCallback, useEffect, useRef, useState } from 'react';
import { agentService, type AgentMetric } from '../services/agentService';
import { coerceMetricNumerics } from '../components/admin/agent-details/agentMetricMerge';
import { mergeMetricSeries, nextChunkRequest, isHistoryExhausted } from '../utils/metricsHistoryPaging';

/**
 * Holds metrics OLDER than the initial load of an agent's history and fetches further chunks
 * on demand. Shared by all charts of one device (a chunk carries cpu/memory/disk together).
 * At most one request is in flight; a result that arrives after the agent changed is discarded.
 */
export function useOlderMetricsHistory(agentId: string, baseOldestMs: number | null) {
  const [older, setOlder] = useState<AgentMetric[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [earliestAvailableMs, setEarliestAvailableMs] = useState<number | null>(null);

  const generationRef = useRef(0);
  const inFlightRef = useRef(false);
  const olderRef = useRef<AgentMetric[]>([]);
  // Start of the time range already requested/covered (may be older than the oldest row if the device had a gap).
  const [cursorMs, setCursorMs] = useState<number | null>(null);
  const cursorRef = useRef<number | null>(null);
  const baseOldestRef = useRef<number | null>(baseOldestMs);
  baseOldestRef.current = baseOldestMs;

  // New device (or remount): drop everything and invalidate any in-flight request.
  useEffect(() => {
    generationRef.current += 1;
    inFlightRef.current = false;
    olderRef.current = [];
    cursorRef.current = null;
    setCursorMs(null);
    setOlder([]);
    setIsLoading(false);
    setExhausted(false);
    setFailed(false);
    setEarliestAvailableMs(null);
  }, [agentId]);

  const coverageStartMs = cursorMs !== null && baseOldestMs !== null ? Math.min(cursorMs, baseOldestMs) : (cursorMs ?? baseOldestMs);

  const loadOlder = useCallback(async (windowHours: number) => {
    if (inFlightRef.current) return;
    const base = baseOldestRef.current;
    const cursor = cursorRef.current;
    const coverageBefore = cursor !== null && base !== null ? Math.min(cursor, base) : (cursor ?? base);
    if (coverageBefore === null || !Number.isFinite(coverageBefore)) return;

    const generation = generationRef.current;
    inFlightRef.current = true;
    setIsLoading(true);
    setFailed(false);
    try {
      const response = await agentService.getAgentMetricsRange(agentId, nextChunkRequest(coverageBefore, windowHours));
      if (generation !== generationRef.current) return; // agent changed meanwhile
      if (!response?.success || !response.data) throw new Error(response?.message || 'metrics range failed');

      const rows = response.data.metrics.map(coerceMetricNumerics);
      const merged = mergeMetricSeries(olderRef.current, rows);
      olderRef.current = merged;
      setOlder(merged);

      const earliest = response.data.earliest_available ? new Date(response.data.earliest_available).getTime() : null;
      setEarliestAvailableMs(earliest);
      const chunkFromMs = new Date(response.data.range.from).getTime();
      if (Number.isFinite(chunkFromMs)) {
        cursorRef.current = chunkFromMs;
        setCursorMs(chunkFromMs);
      }
      if (isHistoryExhausted(response.data.earliest_available, response.data.range.from, coverageBefore)) {
        setExhausted(true);
      }
    } catch (err) {
      if (generation !== generationRef.current) return;
      console.warn('Failed to load older metrics:', err);
      setFailed(true);
    } finally {
      if (generation === generationRef.current) {
        inFlightRef.current = false;
        setIsLoading(false);
      }
    }
  }, [agentId]);

  return { older, isLoading, exhausted, failed, earliestAvailableMs, coverageStartMs, loadOlder };
}
