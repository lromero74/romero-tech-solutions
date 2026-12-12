import { useEffect, useState } from 'react';

interface PolledValueOptions {
  intervalMs?: number;
  minGapMs?: number;
}

/**
 * Polls fetchFn: on mount, every intervalMs while the document is visible,
 * and when the tab becomes visible / window regains focus (throttled to one
 * fetch per minGapMs). A null/failed result never replaces a known good value.
 * No overlapping in-flight requests; cleaned up on unmount.
 */
export function usePolledValue<T>(
  fetchFn: () => Promise<T | null>,
  { intervalMs = 5 * 60 * 1000, minGapMs = 30 * 1000 }: PolledValueOptions = {}
): T | null {
  const [value, setValue] = useState<T | null>(null);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let lastStart = -Infinity;

    const run = (force = false) => {
      if (cancelled || inFlight) return;
      const now = Date.now();
      if (!force && now - lastStart < minGapMs) return;
      lastStart = now;
      inFlight = true;
      Promise.resolve()
        .then(fetchFn)
        .then((v) => {
          if (!cancelled && v !== null && v !== undefined) setValue(v);
        })
        .catch(() => { /* keep previous value */ })
        .finally(() => { inFlight = false; });
    };

    const onWake = () => {
      if (document.visibilityState === 'visible') run();
    };

    run(true);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') run();
    }, intervalMs);
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [fetchFn, intervalMs, minGapMs]);

  return value;
}
