import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), getBlob: jest.fn() },
  default: {},
}));
let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));
const mockDownload = jest.fn();
jest.mock('../../../services/fleetReportService', () => {
  const actual = jest.requireActual('../../../services/fleetReportService');
  return { ...actual, downloadBlob: (...a: unknown[]) => mockDownload(...a) };
});
jest.mock('../../../components/admin/MonthlyReportsPanel', () => ({
  __esModule: true,
  default: () => <div data-testid="monthly-reports-panel-stub" />,
}));

import { apiService } from '../../../services/apiService';
import AdminReports from '../../../components/admin/AdminReports';

const get = apiService.get as jest.Mock;
const getBlob = apiService.getBlob as jest.Mock;

const alerts = { critical: 0, high: 0, warning: 2, medium: 0, low: 0 };
const REPORT = {
  success: true,
  data: {
    generated_at: '2026-12-06T00:00:00Z',
    open_alerts_window_days: 30,
    period: { days: 30, from: '2026-11-06T00:00:00Z', to: '2026-12-06T00:00:00Z', uptime_is_estimate: true },
    businesses: [{
      business_id: 'b1', business_name: 'Acme <b>Co</b>',
      summary: {
        device_count: 1, last_seen: { online: 1, recent: 0, days: 0, stale: 0, never: 0 },
        health: { green: 0, amber: 1, red: 0 },
        open_alerts: { ...alerts, total: 2 },
        devices_av_off: 1, devices_firewall_off: 0, devices_disk_warning: 1, devices_backup_issues: 0, devices_os_end_of_life: 0,
        patch_compliance: { devices_assessed: 1, devices_not_assessed: 0, percent_no_pending_patches: 0, percent_no_security_patches_pending: 100, total_pending_patches: 3, total_pending_security_patches: 0 },
        uptime: { percent: 97.5, up_buckets: 39, expected_buckets: 40, estimate: true },
      },
      devices: [{
        id: 'd1', device_name: 'LAPTOP-1', hostname: 'laptop1', device_type: 'laptop', os_type: 'windows', os_version: '11',
        last_heartbeat: '2026-12-05T23:59:00Z', last_seen_bucket: 'online', metric_collected_at: '2026-12-05T23:59:00Z',
        disk_percent: 88, patches_available: 3, security_patches_available: 0, eol_status: null, days_until_eol: null,
        antivirus_enabled: false, firewall_enabled: true, backups_with_issues: 0, open_alerts: alerts,
        health: { status: 'amber', reasons: [{ severity: 'amber', code: 'disk_warning', message: 'Disk is 88% full' }] },
        uptime: { percent: 97.5, up_buckets: 39, expected_buckets: 40, estimate: true },
      }],
    }],
  },
};

describe('AdminReports', () => {
  beforeEach(() => { get.mockReset(); getBlob.mockReset(); mockDownload.mockReset(); mockPerms = {}; });

  it('denies without permission and makes no data call', () => {
    render(<AdminReports />);
    expect(screen.getByRole('alert')).toHaveTextContent(/do not have permission/i);
    expect(get).not.toHaveBeenCalled();
  });

  it('renders summary and devices; text is escaped', async () => {
    mockPerms = { 'view.fleet_reports.enable': true };
    get.mockResolvedValue(REPORT);
    render(<AdminReports />);
    const card = await screen.findByTestId('fleet-summary-card');
    expect(within(card).getByText('Acme <b>Co</b>')).toBeInTheDocument();
    expect(within(card).getByText('97.5%')).toBeInTheDocument();
    expect(within(card).getByText('Uptime (estimate)')).toBeInTheDocument();
    const table = screen.getByTestId('fleet-device-table');
    expect(within(table).getByText('LAPTOP-1')).toBeInTheDocument();
    expect(within(table).getByText('Disk is 88% full')).toBeInTheDocument();
    expect(screen.getByText(/ESTIMATE/)).toBeInTheDocument();
    expect(screen.getByText('Open alerts (last 30 days)')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/admin/fleet-reports', { params: { days: '30' } });
  });

  it('filter changes call the API with the right query', async () => {
    mockPerms = { 'view.fleet_reports.enable': true };
    get.mockResolvedValue(REPORT);
    render(<AdminReports />);
    await screen.findByTestId('fleet-summary-card');
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '90' } });
    await waitFor(() => expect(get).toHaveBeenLastCalledWith('/admin/fleet-reports', { params: { days: '90' } }));
    fireEvent.change(screen.getByLabelText('Business'), { target: { value: 'b1' } });
    await waitFor(() => expect(get).toHaveBeenLastCalledWith('/admin/fleet-reports', { params: { businessId: 'b1', days: '90' } }));
  });

  it('shows an error state', async () => {
    mockPerms = { 'view.fleet_reports.enable': true };
    get.mockRejectedValue(new Error('boom'));
    render(<AdminReports />);
    expect(await screen.findByText('boom')).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    mockPerms = { 'view.fleet_reports.enable': true };
    get.mockResolvedValue({ success: true, data: { ...REPORT.data, businesses: [] } });
    render(<AdminReports />);
    expect(await screen.findByText(/No monitored devices/)).toBeInTheDocument();
  });

  it('CSV button fetches the blob and triggers the download helper', async () => {
    mockPerms = { 'view.fleet_reports.enable': true };
    get.mockResolvedValue(REPORT);
    const blob = new Blob(['a,b'], { type: 'text/csv' });
    getBlob.mockResolvedValue(blob);
    render(<AdminReports />);
    await screen.findByTestId('fleet-summary-card');
    fireEvent.click(screen.getByRole('button', { name: /export csv/i }));
    await waitFor(() => expect(mockDownload).toHaveBeenCalledWith(blob, 'fleet-report.csv'));
    expect(getBlob).toHaveBeenCalledWith('/admin/fleet-reports/export.csv', { params: { days: '30' } });
  });
});
