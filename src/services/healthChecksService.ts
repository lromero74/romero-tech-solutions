/**
 * Stage 1 Health Checks API client.
 *
 * Backend endpoints:
 *   GET /api/agents/:agent_id/health-checks
 *   GET /api/agents/:agent_id/health-checks/:check_type/history
 *
 * See docs/PRPs/STAGE1_HEALTH_CHECKS.md.
 */
import apiService from './apiService';

export type HealthCheckSeverity = 'info' | 'warning' | 'critical';

export type HealthCheckType =
  // Stage 1
  | 'reboot_pending'
  | 'time_drift'
  | 'crashdumps'
  | 'top_processes'
  | 'listening_ports'
  | 'update_history_failures'
  | 'domain_status'
  | 'mapped_drives'
  // Stage 2.4 / 2.5 / 2.6
  | 'battery_health'
  | 'power_policy'
  | 'gpu_status'
  // Stage 3.7 / 3.5 / 3.2
  | 'certificate_expiry'
  | 'scheduled_tasks'
  | 'peripherals'
  // Stage 3.6 / 3.3 / 3.4
  | 'logon_history'
  | 'browser_extensions'
  | 'license_keys';

export interface HealthCheckResult {
  check_type: HealthCheckType;
  severity: HealthCheckSeverity;
  passed: boolean;
  payload: Record<string, unknown>;
  collected_at: string;
  reported_at: string;
}

export interface HealthCheckHistoryPoint {
  severity: HealthCheckSeverity;
  passed: boolean;
  payload: Record<string, unknown>;
  collected_at: string;
}

interface HealthCheckListResponse {
  success: boolean;
  data: HealthCheckResult[];
}

interface HealthCheckHistoryResponse {
  success: boolean;
  data: HealthCheckHistoryPoint[];
}

export interface CertIgnoreEntry {
  id: string;
  serial_number: string;
  subject: string;
  reason: string | null;
  created_by: string | null;
  created_at: string;
}

export const healthChecksService = {
  list(agentId: string): Promise<HealthCheckListResponse> {
    return apiService.get<HealthCheckListResponse>(`/agents/${agentId}/health-checks`);
  },

  history(
    agentId: string,
    checkType: HealthCheckType,
    days = 30
  ): Promise<HealthCheckHistoryResponse> {
    const clamped = Math.min(Math.max(days, 1), 90);
    return apiService.get<HealthCheckHistoryResponse>(
      `/agents/${agentId}/health-checks/${checkType}/history?days=${clamped}`
    );
  },

  // Per-device certificate ignore list (staff, manage.alert_rules.enable).
  listCertIgnores(agentId: string): Promise<{ success: boolean; data: CertIgnoreEntry[] }> {
    return apiService.get(`/admin/agents/${encodeURIComponent(agentId)}/cert-ignores`);
  },

  ignoreCert(agentId: string, body: { serial_number: string; subject: string; reason?: string }) {
    return apiService.post<{ success: boolean; data: CertIgnoreEntry; severity: HealthCheckSeverity }>(
      `/admin/agents/${encodeURIComponent(agentId)}/cert-ignores`, body);
  },

  unignoreCert(agentId: string, ignoreId: string) {
    return apiService.delete<{ success: boolean; severity: HealthCheckSeverity }>(
      `/admin/agents/${encodeURIComponent(agentId)}/cert-ignores/${encodeURIComponent(ignoreId)}`);
  },
};

export default healthChecksService;
