import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn(), put: jest.fn() },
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

import { apiService } from '../../../services/apiService';
import MonthlyReportCard from '../../../components/client/MonthlyReportCard';

const get = apiService.get as jest.Mock;
const sev = (t = 0, r = 0) => ({ triggered: t, resolved: r });
const REPORT = {
  success: true,
  data: {
    business_name: 'Biz',
    period: { label: 'November 2026', start: null, end: null },
    generated_at: '2026-12-01T00:00:00Z',
    headline: { status: 'amber', text: 'x' },
    devices_monitored: 3,
    health_counts: { green: 2, amber: 1, red: 0 },
    uptime: { percent: 99.5, is_estimate: true, label: 'x' },
    patch_compliance: { percent: 66.7, devices_assessed: 3, label: 'y' },
    alerts: { triggered: 4, resolved: 3, by_severity: { critical: sev(1, 1), high: sev(), warning: sev(3, 2), medium: sev(), low: sev() } },
    needs_attention: [{ name: '<b>PC-1</b>', status: 'amber', reasons: ['Disk is 90% full'], recommended_actions: ['Free up disk space.'] }],
    needs_attention_total: 1,
    what_we_did: ['Resolved 3 monitoring alerts on your devices.'],
  },
};

beforeEach(() => { get.mockReset(); });

test('renders the last report from the client route and labels uptime as an estimate', async () => {
  get.mockResolvedValue(REPORT);
  render(<MonthlyReportCard />);
  await waitFor(() => expect(screen.getByTestId('monthly-report-headline')).toBeInTheDocument());
  expect(get).toHaveBeenCalledWith('/client/fleet-reports/monthly');
  expect(screen.getByText(/November 2026/)).toBeInTheDocument();
  expect(screen.getByText('Uptime (estimate)')).toBeInTheDocument();
  expect(screen.getByText('99.5%')).toBeInTheDocument();
  expect(screen.getByText('Some of your devices need attention.')).toBeInTheDocument();
  expect(screen.getByText('Resolved 3 monitoring alerts on your devices.')).toBeInTheDocument();
  expect(screen.getByText('Free up disk space.', { exact: false })).toBeInTheDocument();
});

test('device names are rendered as text, never as HTML', async () => {
  get.mockResolvedValue(REPORT);
  const { container } = render(<MonthlyReportCard />);
  await waitFor(() => expect(screen.getByText('<b>PC-1</b>')).toBeInTheDocument());
  expect(container.querySelector('b')).toBeNull();
});

test('print button calls window.print; print CSS is present', async () => {
  get.mockResolvedValue(REPORT);
  const print = jest.fn();
  Object.defineProperty(window, 'print', { value: print, configurable: true });
  const { container } = render(<MonthlyReportCard />);
  await waitFor(() => expect(screen.getByTestId('monthly-report-headline')).toBeInTheDocument());
  fireEvent.click(screen.getByTestId('monthly-report-print'));
  expect(print).toHaveBeenCalled();
  expect(container.querySelector('style')?.textContent).toContain('@media print');
});

test('error state offers a retry', async () => {
  get.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(REPORT);
  render(<MonthlyReportCard />);
  const retry = await screen.findByText('Try again');
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByTestId('monthly-report-headline')).toBeInTheDocument());
});
