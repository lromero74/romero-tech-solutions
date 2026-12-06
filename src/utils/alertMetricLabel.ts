const LABELS: Record<string, string> = { cpu: 'CPU', memory: 'Memory', disk: 'Disk' };

/** "Memory 30.5%" / "Memory" / null (unknown metric -> hidden). */
export function formatAlertMetric(metricType?: string, metricValue?: number | string): string | null {
  const label = metricType ? LABELS[metricType] : undefined;
  if (!label) return null;
  const n = typeof metricValue === 'string' && metricValue.trim() !== '' ? Number(metricValue) : metricValue;
  return typeof n === 'number' && Number.isFinite(n) ? `${label} ${n.toFixed(1)}%` : label;
}
