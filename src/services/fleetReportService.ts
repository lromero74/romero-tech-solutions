import { apiService } from './apiService';

// Staff fleet-health report wrapper. All calls go through apiService.
// Shape mirrors backend/services/fleetReportService.js (getFleetReport).

export type HealthStatus = 'green' | 'amber' | 'red';
export type LastSeenBucket = 'online' | 'recent' | 'days' | 'stale' | 'never';

export interface HealthReason { severity: 'red' | 'amber'; code: string; message: string }
export interface AlertCounts { critical: number; high: number; warning: number; medium: number; low: number; total?: number }
export interface UptimeEstimate { percent: number | null; up_buckets: number; expected_buckets: number; estimate: true }

export interface FleetDevice {
  id: string;
  device_name: string | null;
  hostname: string | null;
  device_type: string | null;
  os_type: string | null;
  os_version: string | null;
  last_heartbeat: string | null;
  last_seen_bucket: LastSeenBucket;
  metric_collected_at: string | null;
  disk_percent: number | null;
  patches_available: number;
  security_patches_available: number;
  eol_status: string | null;
  days_until_eol: number | null;
  antivirus_enabled: boolean | null;
  firewall_enabled: boolean | null;
  backups_with_issues: number;
  open_alerts: AlertCounts;
  health: { status: HealthStatus; reasons: HealthReason[] };
  uptime: UptimeEstimate;
}

export interface FleetSummary {
  device_count: number;
  last_seen: Record<LastSeenBucket, number>;
  health: Record<HealthStatus, number>;
  open_alerts: AlertCounts & { total: number };
  devices_av_off: number;
  devices_firewall_off: number;
  devices_disk_warning: number;
  devices_backup_issues: number;
  devices_os_end_of_life: number;
  patch_compliance: {
    devices_assessed: number;
    devices_not_assessed: number;
    percent_no_pending_patches: number | null;
    percent_no_security_patches_pending: number | null;
    total_pending_patches: number;
    total_pending_security_patches: number;
  };
  uptime: UptimeEstimate;
}

export interface FleetBusiness {
  business_id: string;
  business_name: string;
  summary: FleetSummary;
  devices: FleetDevice[];
}

export interface FleetReport {
  generated_at: string;
  open_alerts_window_days: number;
  period: { days: number; from: string; to: string; uptime_is_estimate: true };
  businesses: FleetBusiness[];
}

export interface FleetReportQuery { businessId?: string; days?: number }

interface Envelope<T> { success: boolean; data?: T; message?: string; error?: string }

const BASE = '/admin/fleet-reports';

const toParams = (q: FleetReportQuery): Record<string, string> => {
  const p: Record<string, string> = {};
  if (q.businessId) p.businessId = q.businessId;
  if (q.days) p.days = String(q.days);
  return p;
};

export const fleetReportService = {
  async get(q: FleetReportQuery = {}): Promise<FleetReport> {
    const res = await apiService.get<Envelope<FleetReport>>(BASE, { params: toParams(q) });
    if (!res || !res.success || !res.data) throw new Error(res?.message || res?.error || 'Failed to load fleet report');
    return res.data;
  },

  /** CSV export as a Blob (auth + credentials handled by apiService.getBlob). */
  exportCsv(q: FleetReportQuery = {}): Promise<Blob> {
    return apiService.getBlob(`${BASE}/export.csv`, { params: toParams(q) });
  },
};

/** Save a Blob as a file via a temporary object-URL link. */
export const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};
