import { useCallback, useState } from 'react';

export const ALERT_LAYOUTS = ['card', 'timeline', 'table'] as const;
export type AlertLayout = (typeof ALERT_LAYOUTS)[number];
export const DEFAULT_ALERT_LAYOUT: AlertLayout = 'card';
export const ALERT_LAYOUT_STORAGE_KEY = 'rts.alertDetails.layout.v1';

/** Validate any untrusted value (e.g. a raw localStorage string) against the allowed ids. */
export function parseAlertLayout(value: unknown): AlertLayout {
  return typeof value === 'string' && (ALERT_LAYOUTS as readonly string[]).includes(value)
    ? (value as AlertLayout)
    : DEFAULT_ALERT_LAYOUT;
}

export function readStoredAlertLayout(): AlertLayout {
  try {
    return parseAlertLayout(window.localStorage.getItem(ALERT_LAYOUT_STORAGE_KEY));
  } catch {
    return DEFAULT_ALERT_LAYOUT;
  }
}

/** Per-browser persisted alert layout choice (card | timeline | table). */
export function useAlertLayout(): [AlertLayout, (next: AlertLayout) => void] {
  const [layout, setLayoutState] = useState<AlertLayout>(readStoredAlertLayout);
  const setLayout = useCallback((next: AlertLayout) => {
    const safe = parseAlertLayout(next);
    setLayoutState(safe);
    try {
      window.localStorage.setItem(ALERT_LAYOUT_STORAGE_KEY, safe);
    } catch {
      /* storage unavailable: keep in-memory choice */
    }
  }, []);
  return [layout, setLayout];
}
