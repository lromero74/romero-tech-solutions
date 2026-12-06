import React from 'react';
import fs from 'fs';
import path from 'path';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn() },
  default: {},
}));
jest.mock('../../../contexts/ClientLanguageContext', () => ({
  useClientLanguage: () => ({
    language: 'en',
    t: (_k: string, a?: unknown, b?: string) => (typeof a === 'string' ? a : b ?? _k),
  }),
}));
jest.mock('../../../contexts/ClientThemeContext', () => ({
  useClientTheme: () => ({ isDarkMode: false }),
}));
jest.mock('../../../components/client/AgentInstallCard', () => ({
  __esModule: true,
  default: () => <div data-testid="agent-install-card" />,
}));
jest.mock('../../../components/client/MonthlyReportCard', () => ({
  __esModule: true,
  default: () => <div data-testid="monthly-report-card-stub" />,
}));

import { apiService } from '../../../services/apiService';
import MyDevices from '../../../components/client/MyDevices';

const get = apiService.get as jest.Mock;

const REPORT = {
  success: true,
  data: {
    generated_at: '2026-12-06T00:00:00Z',
    open_alerts_window_days: 7,
    period: { days: 30, uptime_is_estimate: true },
    summary: {
      device_count: 2,
      last_seen: { online: 1, recent: 1, days: 0, stale: 0, never: 0 },
      health: { green: 1, amber: 0, red: 1 },
      open_alerts: { total: 3 },
      patch_compliance: { devices_assessed: 2, percent_no_pending_patches: 50 },
      uptime: { percent: 98.5, estimate: true },
    },
    devices: [
      {
        id: 'd1', device_name: 'Front Desk PC', hostname: 'frontdesk', os_type: 'Windows', os_version: '11',
        last_heartbeat: '2026-12-05T23:59:00Z', last_seen_bucket: 'online', disk_percent: 40,
        patches_available: 0, security_patches_available: 0, health_status: 'green', health_reasons: [], uptime_percent: 99,
      },
      {
        id: 'd2', device_name: '<b>Back Office</b>', hostname: 'backoffice', os_type: 'macOS', os_version: '14',
        last_heartbeat: '2026-12-05T10:00:00Z', last_seen_bucket: 'recent', disk_percent: 95,
        patches_available: 4, security_patches_available: 1, health_status: 'red',
        health_reasons: [{ severity: 'red', message: 'The disk is almost full' }], uptime_percent: 90,
      },
    ],
  },
};

describe('MyDevices', () => {
  beforeEach(() => get.mockReset());

  it('loads via apiService and renders summary and device cards', async () => {
    get.mockResolvedValue(REPORT);
    render(<MyDevices />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(await screen.findByTestId('my-devices-summary')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/client/fleet-reports');
    expect(screen.getByTestId('my-devices-overall')).toHaveTextContent('Some of your devices need action.');
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('98.5%')).toBeInTheDocument();
    expect(screen.getByText(/estimate based on how often/i)).toBeInTheDocument();
    expect(screen.getAllByTestId('my-device-card')).toHaveLength(2);
    expect(screen.getByText('Front Desk PC')).toBeInTheDocument();
    expect(screen.getByText('Healthy')).toBeInTheDocument();
    expect(screen.getByText('Action needed')).toBeInTheDocument();
    expect(screen.getByText('The disk is almost full')).toBeInTheDocument();
    // device name is rendered as text, never as markup
    expect(screen.getByText('<b>Back Office</b>')).toBeInTheDocument();
  });

  it('does not leak internal fields into the DOM', async () => {
    get.mockResolvedValue(REPORT);
    const { container } = render(<MyDevices />);
    await screen.findByTestId('my-devices-summary');
    const html = container.innerHTML;
    for (const leak of ['disk_percent', 'patches_available', 'health_status', 'last_seen_bucket', 'uptime_percent', 'hostname', 'generated_at', '"id"']) {
      expect(html).not.toContain(leak);
    }
    expect(html).not.toContain('backoffice');
  });

  it('shows a friendly empty state with the install flow', async () => {
    get.mockResolvedValue({ success: true, data: { ...REPORT.data, devices: [], summary: { ...REPORT.data.summary, device_count: 0 } } });
    render(<MyDevices />);
    expect(await screen.findByTestId('my-devices-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('agent-install-card')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Install on a device' }));
    expect(screen.getByTestId('agent-install-card')).toBeInTheDocument();
  });

  it('shows an error state and retries', async () => {
    get.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(REPORT);
    render(<MyDevices />);
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load your device information.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('my-devices-summary')).toBeInTheDocument());
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('refresh button reloads', async () => {
    get.mockResolvedValue(REPORT);
    render(<MyDevices />);
    await screen.findByTestId('my-devices-summary');
    fireEvent.click(screen.getByTestId('my-devices-refresh'));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });
});

describe('094_client_devices_translations.sql', () => {
  const read = (p: string) => fs.readFileSync(path.join(__dirname, '../../../', p), 'utf8');
  const migration = fs.readFileSync(path.join(__dirname, '../../../../backend/migrations/094_client_devices_translations.sql'), 'utf8');
  const rowRe = /^\s*\('client', '([^']+)', '((?:[^']|'')*)', '((?:[^']|'')*)'\),?$/gm;
  const rows = [...migration.matchAll(rowRe)].map((m) => ({ key: m[1], en: m[2], es: m[3] }));

  it('has unique keys, no empty values, matching placeholders', () => {
    expect(rows.length).toBeGreaterThan(25);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    expect(rows.filter((r) => !r.en.trim() || !r.es.trim())).toEqual([]);
    const ph = (s: string) => (s.match(/\{+\w+\}+/g) || []).sort().join(',');
    expect(rows.filter((r) => ph(r.en) !== ph(r.es)).map((r) => r.key)).toEqual([]);
  });

  it('seeds every key MyDevices calls via t()', () => {
    const keys = new Set(rows.map((r) => r.key));
    const used = new Set<string>(['dashboard.nav.myDevices']);
    for (const m of read('components/client/MyDevices.tsx').matchAll(/t\('(client\.devices\.[\w.]+)'/g)) used.add(m[1]);
    for (const s of ['green', 'amber', 'red']) used.add(`client.devices.status.${s}`);
    for (const s of ['green', 'amber', 'red', 'none']) used.add(`client.devices.overall.${s}`);
    for (const s of ['online', 'recent', 'days', 'stale', 'never']) used.add(`client.devices.lastSeen.${s}`);
    expect([...used].filter((k) => !keys.has(k))).toEqual([]);
  });
});
