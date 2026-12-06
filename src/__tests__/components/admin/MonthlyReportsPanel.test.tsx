import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn(), put: jest.fn() },
  default: {},
}));
let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));

import { apiService } from '../../../services/apiService';
import MonthlyReportsPanel from '../../../components/admin/MonthlyReportsPanel';

const get = apiService.get as jest.Mock;
const post = apiService.post as jest.Mock;
const put = apiService.put as jest.Mock;

const ROWS = [
  { business_id: 'b1', business_name: 'Acme <i>Co</i>', monthly_report_enabled: false, last_period_start: null, last_status: null, last_sent_at: null, last_recipient_count: null },
];
const LOG = [{ id: 1, business_id: 'b1', business_name: 'Acme <i>Co</i>', period_start: '2026-11-01', period_end: '2026-11-30', claimed_at: '2026-12-01T10:00:00Z', sent_at: '2026-12-01T10:00:05Z', recipient_count: 2, status: 'sent' }];

beforeEach(() => {
  get.mockReset(); post.mockReset(); put.mockReset();
  mockPerms = { 'manage.monthly_reports.enable': true };
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('/log')) return { success: true, data: LOG };
    if (url.endsWith('/preview')) return { success: true, data: { html: '<html><body><script>alert(1)</script>hi</body></html>', subject: 's' } };
    return { success: true, data: ROWS };
  });
});

test('lists businesses (as text) with the toggle off and the send log', async () => {
  const { container } = render(<MonthlyReportsPanel />);
  await waitFor(() => expect(screen.getAllByText('Acme <i>Co</i>').length).toBeGreaterThan(0));
  expect(container.querySelector('i')).toBeNull();
  expect(screen.getByLabelText('Monthly report enabled for Acme <i>Co</i>')).not.toBeChecked();
  expect(screen.getByText('2026-11')).toBeInTheDocument();
});

test('toggle PUTs a boolean to the settings route and reloads', async () => {
  put.mockResolvedValue({ success: true, data: {} });
  render(<MonthlyReportsPanel />);
  const box = await screen.findByLabelText('Monthly report enabled for Acme <i>Co</i>');
  fireEvent.click(box);
  await waitFor(() => expect(put).toHaveBeenCalledWith('/admin/monthly-reports/b1/settings', { enabled: true }));
});

test('preview renders in a fully sandboxed iframe via srcDoc', async () => {
  const { container } = render(<MonthlyReportsPanel />);
  fireEvent.click(await screen.findByText('Preview'));
  await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
  const frame = container.querySelector('iframe') as HTMLIFrameElement;
  expect(frame.getAttribute('sandbox')).toBe('');
  expect(frame.getAttribute('srcdoc')).toContain('hi');
});

test('send test POSTs without any recipient in the body and confirms', async () => {
  post.mockResolvedValue({ success: true, data: { sent: 1 } });
  render(<MonthlyReportsPanel />);
  fireEvent.click(await screen.findByText('Send test to me'));
  await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/monthly-reports/b1/test'));
  expect(await screen.findByText('Test email sent to your own address.')).toBeInTheDocument();
});

test('without the manage permission the toggle is disabled and no send-test button shows', async () => {
  mockPerms = {};
  render(<MonthlyReportsPanel />);
  const box = await screen.findByLabelText('Monthly report enabled for Acme <i>Co</i>');
  expect(box).toBeDisabled();
  expect(screen.queryByText('Send test to me')).toBeNull();
});

test('shows an error when loading fails', async () => {
  get.mockRejectedValue(new Error('nope'));
  render(<MonthlyReportsPanel />);
  expect(await screen.findByRole('alert')).toHaveTextContent('nope');
});
