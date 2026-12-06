import { useCallback, useEffect, useRef } from 'react';
import type { HistoryPaging } from '../types';
import {
  LOAD_DEBOUNCE_MS,
  hoursToMs,
  resolveViewport,
  shouldLoadOlder,
  type Viewport,
} from '../../../../utils/metricsHistoryPaging';

interface Props {
  paging?: HistoryPaging;
  chartData: { timestamp: string }[];
  selectedTimeWindow: number; // hours
  viewportRef: React.MutableRefObject<Viewport | null>;
}

/**
 * Decides when the chart should ask for older history. `scheduleCheck` is called from dataZoom
 * events (debounced); an effect also re-checks after data/window/loading changes, so a freshly
 * selected wide window (or a chunk that still leaves the left edge near the boundary) keeps loading.
 * The decision itself lives in utils/metricsHistoryPaging (pure, unit-tested).
 */
export const useHistoryPaging = ({ paging, chartData, selectedTimeWindow, viewportRef }: Props) => {
  const pagingRef = useRef(paging);
  pagingRef.current = paging;
  const dataRef = useRef(chartData);
  dataRef.current = chartData;
  const windowRef = useRef(selectedTimeWindow);
  windowRef.current = selectedTimeWindow;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const evaluate = useCallback((userInitiated: boolean) => {
    const p = pagingRef.current;
    const data = dataRef.current;
    if (!p || data.length < 2) return;
    if (p.failed && !userInitiated) return; // do not hammer a failing endpoint automatically
    const first = new Date(data[0].timestamp).getTime();
    const last = new Date(data[data.length - 1].timestamp).getTime();
    const windowMs = hoursToMs(windowRef.current);
    const vp = resolveViewport(viewportRef.current, windowMs, first, last);
    if (shouldLoadOlder({
      viewStartMs: vp.startMs,
      coverageStartMs: p.coverageStartMs,
      windowMs,
      earliestAvailableMs: p.earliestAvailableMs,
      isLoading: p.isLoading,
      exhausted: p.exhausted,
    })) {
      p.loadOlder(windowRef.current);
    }
  }, [viewportRef]);

  const scheduleCheck = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => evaluate(true), LOAD_DEBOUNCE_MS);
  }, [evaluate]);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  useEffect(() => {
    evaluate(false);
  }, [evaluate, chartData, selectedTimeWindow, paging?.isLoading, paging?.exhausted, paging?.coverageStartMs]);

  return { scheduleCheck };
};
