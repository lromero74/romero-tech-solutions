import { useEffect, useState } from 'react';
import { apiService } from '../services/apiService';
import type { EngagementEstimate } from '../utils/engagementEstimate';

const DEBOUNCE_MS = 300;

interface EstimateState {
  key: string;
  estimate: EngagementEstimate | null;
  error: boolean;
}

export interface UseEngagementEstimateResult {
  estimate: EngagementEstimate | null;
  loading: boolean;
  error: boolean;
}

/**
 * Server-side estimate for a slot (GET /client/scheduler/estimate), debounced,
 * with stale requests aborted. The returned estimate always belongs to the
 * CURRENT start/duration (pass `serviceRequestId` only when rescheduling an
 * existing request so it is not counted as a prior engagement): while a new slot is being priced, `estimate` is null
 * and `loading` is true (never a stale price for a different slot).
 */
export function useEngagementEstimate(
  start: Date | null,
  durationMinutes: number | null,
  serviceRequestId?: string | null
): UseEngagementEstimateResult {
  const valid =
    !!start && !Number.isNaN(start.getTime()) && durationMinutes !== null && Number.isFinite(durationMinutes) && durationMinutes >= 1;
  const key = valid ? `${start!.toISOString()}|${Math.round(durationMinutes!)}|${serviceRequestId || ''}` : '';
  const [state, setState] = useState<EstimateState>({ key: '', estimate: null, error: false });

  useEffect(() => {
    if (!key) return;
    const [startIso, minutes, requestId] = key.split('|');
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await apiService.get<{ success: boolean; data?: EngagementEstimate }>(
          '/client/scheduler/estimate',
          { params: requestId
            ? { start: startIso, durationMinutes: minutes, serviceRequestId: requestId }
            : { start: startIso, durationMinutes: minutes }, signal: controller.signal }
        );
        if (controller.signal.aborted) return;
        if (res && res.success && res.data) setState({ key, estimate: res.data, error: false });
        else setState({ key, estimate: null, error: true });
      } catch {
        if (controller.signal.aborted) return;
        setState({ key, estimate: null, error: true });
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key]);

  if (!key) return { estimate: null, loading: false, error: false };
  const current = state.key === key;
  return {
    estimate: current ? state.estimate : null,
    loading: !current,
    error: current && state.error
  };
}
