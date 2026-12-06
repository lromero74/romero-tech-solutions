import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import AlertIncidents, { statusLabel } from '../../../components/admin/AlertIncidents';
import { apiService } from '../../../services/apiService';
import { usePermission } from '../../../hooks/usePermission';

jest.mock('../../../services/apiService', () => ({
  apiService: { get: jest.fn(), post: jest.fn(), put: jest.fn() },
}));
jest.mock('../../../hooks/usePermission', () => ({ usePermission: jest.fn() }));

const api = apiService as jest.Mocked<typeof apiService>;
const perms = (view: boolean, manage: boolean) =>
  (usePermission as jest.Mock).mockReturnValue({
    checkPermission: (k: string) => (k === 'view.alert_incidents.enable' ? view : k === 'manage.alert_incidents.enable' ? manage : false),
  });
const inc = (o = {}) => ({ id: 'i1', title: 'CPU high', category: 'cpu:bearish', severity: 'critical', status: 'open', alert_count: 3,
  opened_at: '2026-12-06T10:00:00Z', device_name: 'PC1', business_name: 'Acme', ...o });
const settings = { enabled: false, minSeverity: 'critical', dedupeHours: 24 };

const wire = (list: unknown[] = [inc()]) => {
  api.get.mockImplementation(async (url: string) => {
    if (url.includes('/settings')) return { success: true, data: settings };
    if (/alert-incidents\/i1$/.test(url)) return { success: true, data: { notes: [{ id: 'n1', note: '<b>x</b>', is_system: false, created_at: '2026-12-06T10:00:00Z' }] } };
    return { success: true, data: { incidents: list } };
  });
  api.post.mockResolvedValue({ success: true });
  api.put.mockResolvedValue({ success: true, data: { ...settings, enabled: true } });
};

beforeEach(() => { jest.clearAllMocks(); wire(); });

test('statusLabel', () => { expect(statusLabel('acknowledged')).toBe('Acknowledged'); });

test('renders nothing and fetches nothing without view permission', () => {
  perms(false, false);
  const { container } = render(<AlertIncidents />);
  expect(container).toBeEmptyDOMElement();
  expect(api.get).not.toHaveBeenCalled();
});

test('viewer sees incidents but no action buttons or settings controls', async () => {
  perms(true, false);
  render(<AlertIncidents />);
  expect(await screen.findByText('CPU high')).toBeInTheDocument();
  expect(screen.getByTestId('incident-status')).toHaveTextContent('Open');
  expect(screen.queryByText('Acknowledge')).toBeNull();
  expect(screen.queryByText('Resolve')).toBeNull();
  expect(screen.queryByText('Turn on')).toBeNull();
  expect(await screen.findByTestId('incident-enabled')).toHaveTextContent('Off');
});

test('empty state and error state', async () => {
  perms(true, false);
  wire([]);
  const { unmount } = render(<AlertIncidents />);
  expect(await screen.findByTestId('incidents-empty')).toBeInTheDocument();
  unmount();
  api.get.mockRejectedValue(new Error('boom'));
  render(<AlertIncidents />);
  expect(await screen.findByRole('alert')).toHaveTextContent('boom');
});

test('status filter refetches with a safely encoded status', async () => {
  perms(true, false);
  render(<AlertIncidents />);
  await screen.findByText('CPU high');
  fireEvent.change(screen.getByLabelText('Status filter'), { target: { value: 'resolved' } });
  await waitFor(() => expect(api.get).toHaveBeenCalledWith('/admin/alert-incidents?status=resolved'));
});

test('manager can acknowledge, assign to me and resolve', async () => {
  perms(true, true);
  render(<AlertIncidents />);
  fireEvent.click(await screen.findByText('Acknowledge'));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admin/alert-incidents/i1/acknowledge', {}));
  fireEvent.click(await screen.findByText('Assign to me'));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/admin/alert-incidents/i1/assign', { to_me: true }));
  fireEvent.click(await screen.findByText('Resolve'));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admin/alert-incidents/i1/resolve', {}));
});

test('resolved incident offers no state actions', async () => {
  perms(true, true);
  wire([inc({ status: 'resolved' })]);
  render(<AlertIncidents />);
  await screen.findByText('CPU high');
  expect(screen.queryByText('Acknowledge')).toBeNull();
  expect(screen.queryByText('Resolve')).toBeNull();
  expect(screen.queryByText('Assign to me')).toBeNull();
});

test('notes render as text (no HTML injection) and can be added; blank is blocked', async () => {
  perms(true, true);
  const { container } = render(<AlertIncidents />);
  fireEvent.click(await screen.findByText('Notes'));
  expect(await screen.findByText(/<b>x<\/b>/)).toBeInTheDocument();
  expect(container.querySelector('b')).toBeNull();
  expect(screen.getByText('Add note')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Add note'), { target: { value: ' called client ' } });
  fireEvent.click(screen.getByText('Add note'));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admin/alert-incidents/i1/notes', { note: 'called client' }));
});

test('manager can toggle automation on via the settings endpoint', async () => {
  perms(true, true);
  render(<AlertIncidents />);
  fireEvent.click(await screen.findByText('Turn on'));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/admin/alert-incidents/settings', { ...settings, enabled: true }));
  await waitFor(() => expect(screen.getByTestId('incident-enabled')).toHaveTextContent('On'));
});
