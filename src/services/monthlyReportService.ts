import { apiService } from './apiService';
import type { HealthReason } from './clientFleetService';

// Monthly client health report: client read-only view + staff controls. All calls go through apiService.
// Shapes mirror backend/services/monthlyReportService.js (buildMonthlyReport).

export type ReportStatus = 'green' | 'amber' | 'red' | 'none';
export type AlertSeverity = 'critical' | 'high' | 'warning' | 'medium' | 'low';

export interface MonthlyReport {
  business_name: string;
  period: { label: string; start: string | null; end: string | null };
  generated_at: string;
  headline: { status: ReportStatus; text: string };
  devices_monitored: number;
  health_counts: { green: number; amber: number; red: number };
  uptime: { percent: number | null; is_estimate: boolean; label: string };
  patch_compliance: { percent: number | null; devices_assessed: number; label: string };
  alerts: { triggered: number; resolved: number; by_severity: Record<AlertSeverity, { triggered: number; resolved: number }> };
  needs_attention: Array<{
    name: string;
    status: 'amber' | 'red';
    reasons: string[];
    /** Structured twin of `reasons` (code + params) for translation; absent on older servers. */
    reason_items?: HealthReason[];
    recommended_actions: string[];
    /** Structured twin of `recommended_actions` (client.monthlyReport.action.<code>). */
    recommended_action_codes?: string[];
  }>;
  needs_attention_total: number;
  what_we_did: string[];
  /** Structured twin of `what_we_did` (client.monthlyReport.did.<code>). */
  what_we_did_items?: Array<{ code: string; params: Record<string, string | number>; message: string }>;
}

export interface MonthlyReportBusinessRow {
  business_id: string;
  business_name: string;
  monthly_report_enabled: boolean;
  last_period_start: string | null;
  last_status: string | null;
  last_sent_at: string | null;
  last_recipient_count: number | null;
}

export interface MonthlyReportLogRow {
  id: number | string;
  business_id: string;
  business_name: string;
  period_start: string;
  period_end: string;
  claimed_at: string;
  sent_at: string | null;
  recipient_count: number;
  status: string;
}

interface Envelope<T> { success: boolean; data?: T; message?: string; error?: string }

const unwrap = <T,>(res: Envelope<T> | undefined, fallback: string): T => {
  if (!res || !res.success || res.data === undefined) throw new Error(res?.message || res?.error || fallback);
  return res.data;
};

const ADMIN = '/admin/monthly-reports';

export const clientMonthlyReportService = {
  async getLast(): Promise<MonthlyReport> {
    return unwrap(await apiService.get<Envelope<MonthlyReport>>('/client/fleet-reports/monthly'), 'Failed to load monthly report');
  }
};

export const adminMonthlyReportService = {
  async list(): Promise<MonthlyReportBusinessRow[]> {
    return unwrap(await apiService.get<Envelope<MonthlyReportBusinessRow[]>>(ADMIN), 'Failed to load monthly report settings');
  },
  async log(): Promise<MonthlyReportLogRow[]> {
    return unwrap(await apiService.get<Envelope<MonthlyReportLogRow[]>>(`${ADMIN}/log`), 'Failed to load send log');
  },
  async preview(businessId: string): Promise<{ html: string; subject: string }> {
    return unwrap(
      await apiService.get<Envelope<{ html: string; subject: string }>>(`${ADMIN}/${encodeURIComponent(businessId)}/preview`, { params: { format: 'json' } }),
      'Failed to load preview'
    );
  },
  async sendTest(businessId: string): Promise<void> {
    unwrap(await apiService.post<Envelope<{ sent: number }>>(`${ADMIN}/${encodeURIComponent(businessId)}/test`), 'Failed to send test email');
  },
  async setEnabled(businessId: string, enabled: boolean): Promise<void> {
    unwrap(await apiService.put<Envelope<unknown>>(`${ADMIN}/${encodeURIComponent(businessId)}/settings`, { enabled }), 'Failed to save setting');
  }
};
