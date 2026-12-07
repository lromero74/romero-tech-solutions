import { apiService } from './apiService';

// Client "My devices" health report. Read-only; the server scopes it to the caller's own business.

export type HealthStatus = 'green' | 'amber' | 'red';
export type LastSeenBucket = 'online' | 'recent' | 'days' | 'stale' | 'never';

/** One health reason. `code` is from a closed list (backend HEALTH_REASON_CODES); `params` are primitives interpolated into the translated text; `message` is the English fallback. */
export interface HealthReason {
  severity: string;
  code: string;
  params: Record<string, string | number>;
  message: string;
}

// Interpolation params must be strings for t(); the English server message is the fallback for unknown codes/keys.
export const reasonParams = (params: Record<string, string | number> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(params || {}).map(([k, v]) => [k, String(v)]));

export interface ClientFleetDevice {
  id: string | number;
  device_name: string | null;
  hostname: string | null;
  os_type: string | null;
  os_version: string | null;
  last_heartbeat: string | null;
  last_seen_bucket: LastSeenBucket;
  disk_percent: number | null;
  patches_available: number | null;
  security_patches_available: number | null;
  health_status: HealthStatus;
  health_reasons: HealthReason[];
  uptime_percent: number | null;
}

export interface ClientFleetSummary {
  device_count: number;
  last_seen: Record<LastSeenBucket, number>;
  health: Record<HealthStatus, number>;
  open_alerts: { total: number };
  patch_compliance: {
    devices_assessed: number;
    percent_no_pending_patches: number | null;
  };
  uptime: { percent: number | null; estimate: boolean };
}

export interface ClientFleetReport {
  generated_at: string;
  open_alerts_window_days: number;
  period: { days: number; uptime_is_estimate: boolean };
  summary: ClientFleetSummary;
  devices: ClientFleetDevice[];
}

interface Envelope<T> { success: boolean; data?: T; message?: string; error?: string }

export const clientFleetService = {
  async getMyFleet(): Promise<ClientFleetReport> {
    const res = await apiService.get<Envelope<ClientFleetReport>>('/client/fleet-reports');
    if (!res || !res.success || !res.data) {
      throw new Error(res?.message || res?.error || 'Failed to load device report');
    }
    return res.data;
  }
};
