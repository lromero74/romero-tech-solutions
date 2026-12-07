/** Alert records of every shape in the codebase (payloads mirror the code that produces them). */
const T0 = '2026-12-06T09:30:00Z';
export const NOW = Date.parse('2026-12-06T12:00:00Z');

const health = (check_type: string, payload: unknown, over: Record<string, unknown> = {}) => ({
  id: 20, agent_id: 'ag-1', agent_name: 'SRV-01', alert_type: 'health_check', metric_type: 'health_check', severity: 'warning',
  alert_name: 'x — warning', alert_description: 'desc. Device: SRV-01.', indicator_count: 1,
  contributing_indicators: { check_type, payload, business_id: 'b' }, triggered_at: T0, ...over,
});

export const FIXTURES: Record<string, Record<string, unknown>> = {
  confluence: {
    id: 1, agent_id: 'ag-1', agent_name: 'FRONT-DESK-PC', alert_type: 'high_utilization', severity: 'high', metric_type: 'cpu',
    metric_value: '91.26', indicator_count: 3, alert_name: 'CPU – High Utilization Alert',
    contributing_indicators: {
      RSI: { value: 82.1, signal: 'high_extreme', isExtreme: true },
      'cpu-stoch': { indicator: 'Stochastic', resource: 'cpu', signal: 'overbought', value: '91', threshold: '>80', resource_value: 91.5, timestamp: T0, clickable: true, agent_id: 'ag-1' },
    },
    triggered_at: T0, notes: 'Looking into it',
  },
  statAnomaly: health('stat_anomaly_cpu_percent', { metric: 'cpu_percent', value: 88, z: 6.1, median: 22, mad: 4, delta: 66, floor: 60, hard: 95, reason: 'CPU high' }),
  statTrend: health('stat_trend_disk_percent', { metric: 'disk_percent', n: 288, slopePerDay: 4.2, r2: 0.97, tStat: 40, current: 84, target: 95, etaDays: 2.6, reason: 'Disk rising' }),
  metricAnomaly: health('metric_anomaly_memory_percent', { metric_type: 'memory_percent', value: 93, baseline_mean: 41.2, baseline_stddev: 6, sustained_minutes: 15 }),
  backup: health('backup_issues', { backups_with_issues: 2, backups_detected: 5, names: ['Nightly', 'Docs'] }),
  certificate: health('certificate_expiry:7d:s1@2026-12-11', { subject: 'CN=mail.example.com', issuer: 'CN=R3', not_after: '2026-12-11T12:00:00Z', days_remaining: 5, band: '7d' }, { severity: 'critical' }),
  healthCheck: health('reboot_pending', { pending: true }),
  agentRule: { id: 'u-1', agent_device_id: 'ag-1', alert_type: 'cpu_high', severity: 'critical', message: 'CPU above threshold', metric_value: 97, threshold_value: 90, status: 'acknowledged', triggered_at: T0, created_at: T0, acknowledged_at: T0, acknowledged_by: null, resolved_at: null },
  unknown: { id: 9, alert_type: 'weird', severity: 'purple', alert_title: 'Odd thing', alert_description: 'Odd happened', triggered_at: T0 },
};
