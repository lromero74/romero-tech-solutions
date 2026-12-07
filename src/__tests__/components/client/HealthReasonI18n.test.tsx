import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn() },
  default: {},
}));

// Mimics the real t(): DB value when the key exists (with {{x}} interpolation), else the string fallback.
let mockDict: Record<string, string> = {};
const mockT = (key: string, a?: unknown, b?: string) => {
  const params = typeof a === 'object' && a ? (a as Record<string, string>) : {};
  const fallback = typeof a === 'string' ? a : b ?? key;
  const tpl = mockDict[key] ?? fallback;
  return Object.keys(params).reduce((o, k) => o.split(`{{${k}}}`).join(params[k]), tpl);
};
jest.mock('../../../contexts/ClientLanguageContext', () => ({
  useClientLanguage: () => ({ language: 'es', t: mockT }),
}));
jest.mock('../../../contexts/ClientThemeContext', () => ({ useClientTheme: () => ({ isDarkMode: false }) }));
jest.mock('../../../components/client/AgentInstallCard', () => ({ __esModule: true, default: () => <div /> }));

import { apiService } from '../../../services/apiService';
import MyDevices from '../../../components/client/MyDevices';
import MonthlyReportCard from '../../../components/client/MonthlyReportCard';

const get = apiService.get as jest.Mock;

const FLEET = {
  success: true,
  data: {
    generated_at: 'x', open_alerts_window_days: 7, period: { days: 30, uptime_is_estimate: true },
    summary: {
      device_count: 1, last_seen: { online: 1, recent: 0, days: 0, stale: 0, never: 0 }, health: { green: 0, amber: 1, red: 0 },
      open_alerts: { total: 0 }, patch_compliance: { devices_assessed: 1, percent_no_pending_patches: 100 }, uptime: { percent: 99, estimate: true },
    },
    devices: [{
      id: 'd', device_name: 'PC', hostname: 'pc', os_type: 'Windows', os_version: '11', last_heartbeat: null, last_seen_bucket: 'online',
      disk_percent: 90, patches_available: 0, security_patches_available: 0, health_status: 'amber', uptime_percent: 1,
      health_reasons: [
        { severity: 'amber', code: 'disk_warning', params: { percent: 90 }, message: 'Disk is 90% full' },
        { severity: 'amber', code: 'brand_new_code', params: {}, message: 'A brand new English reason' },
      ],
    }],
  },
};

const sev = (t = 0, r = 0) => ({ triggered: t, resolved: r });
const MONTHLY = {
  success: true,
  data: {
    business_name: 'B', period: { label: 'November 2026', start: null, end: null }, generated_at: 'x',
    headline: { status: 'amber', text: 'x' }, devices_monitored: 1, health_counts: { green: 0, amber: 1, red: 0 },
    uptime: { percent: 99, is_estimate: true, label: 'x' }, patch_compliance: { percent: 50, devices_assessed: 1, label: 'y' },
    alerts: { triggered: 0, resolved: 0, by_severity: { critical: sev(), high: sev(), warning: sev(), medium: sev(), low: sev() } },
    needs_attention: [{
      name: 'PC', status: 'amber', reasons: ['Disk is 90% full'],
      reason_items: [{ severity: 'amber', code: 'disk_warning', params: { percent: 90 }, message: 'Disk is 90% full' }],
      recommended_actions: ['Free up disk space or plan a storage upgrade.'], recommended_action_codes: ['disk_warning'],
    }],
    needs_attention_total: 1,
    what_we_did: ['Resolved 3 monitoring alerts on your devices.'],
    what_we_did_items: [{ code: 'alertsResolved', params: { count: 3 }, message: 'Resolved 3 monitoring alerts on your devices.' }],
  },
};

// MyDevices embeds MonthlyReportCard, so route by URL.
const route = (fleet: unknown, monthly: unknown) =>
  get.mockImplementation((url: string) => Promise.resolve(url.includes('monthly') ? monthly : fleet));

beforeEach(() => { get.mockReset(); mockDict = {}; });

test('MyDevices renders the translated reason with params, and the English message for an unknown code', async () => {
  mockDict = { 'client.devices.reason.disk_warning': 'El disco está lleno al {{percent}}%.' };
  route(FLEET, MONTHLY);
  render(<MyDevices />);
  await waitFor(() => expect(screen.getAllByText('El disco está lleno al 90%.').length).toBeGreaterThan(0));
  expect(screen.getByText('A brand new English reason')).toBeInTheDocument();
});

test('MyDevices falls back to the server English message when the key is missing', async () => {
  route(FLEET, MONTHLY);
  render(<MyDevices />);
  await waitFor(() => expect(screen.getAllByText('Disk is 90% full').length).toBeGreaterThan(0));
});

test('MonthlyReportCard renders translated reasons, actions and what-we-did', async () => {
  mockDict = {
    'client.devices.reason.disk_warning': 'El disco está lleno al {{percent}}%.',
    'client.monthlyReport.action.disk_warning': 'Libere espacio en el disco.',
    'client.monthlyReport.did.alertsResolved': 'Resolvimos {{count}} alerta(s).',
  };
  get.mockResolvedValue(MONTHLY);
  render(<MonthlyReportCard />);
  await waitFor(() => expect(screen.getByText('El disco está lleno al 90%.')).toBeInTheDocument());
  expect(screen.getByText('Libere espacio en el disco.', { exact: false })).toBeInTheDocument();
  expect(screen.getByText('Resolvimos 3 alerta(s).')).toBeInTheDocument();
});

test('MonthlyReportCard falls back to English when keys are missing', async () => {
  get.mockResolvedValue(MONTHLY);
  render(<MonthlyReportCard />);
  await waitFor(() => expect(screen.getByText('Disk is 90% full')).toBeInTheDocument());
  expect(screen.getByText('Free up disk space or plan a storage upgrade.', { exact: false })).toBeInTheDocument();
  expect(screen.getByText('Resolved 3 monitoring alerts on your devices.')).toBeInTheDocument();
});
