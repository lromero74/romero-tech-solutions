import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import AlertRuleSwitches from '../../../components/admin/AlertRuleSwitches';
import { apiService } from '../../../services/apiService';
import { usePermission } from '../../../hooks/usePermission';

jest.mock('../../../services/apiService', () => ({ apiService: { get: jest.fn(), put: jest.fn() } }));
jest.mock('../../../hooks/usePermission', () => ({ usePermission: jest.fn() }));

const api = apiService as jest.Mocked<typeof apiService>;
const perms = (view: boolean, manage: boolean) =>
  (usePermission as jest.Mock).mockReturnValue({
    checkPermission: (k: string) => (k === 'view.alert_incidents.enable' ? view : k === 'manage.alert_rules.enable' ? manage : false),
  });

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockResolvedValue({ success: true, data: { backupEnabled: true, certificateEnabled: false } });
});

test('renders nothing and fetches nothing without view permission', () => {
  perms(false, false);
  const { container } = render(<AlertRuleSwitches />);
  expect(container).toBeEmptyDOMElement();
  expect(api.get).not.toHaveBeenCalled();
});

test('shows On/Off states; read-only (no buttons) without manage permission', async () => {
  perms(true, false);
  render(<AlertRuleSwitches />);
  expect(await screen.findByTestId('rule-backupEnabled')).toHaveTextContent('On');
  expect(screen.getByTestId('rule-certificateEnabled')).toHaveTextContent('Off');
  expect(screen.queryByRole('button')).toBeNull();
});

test('toggle sends the full body with only that key flipped and updates state', async () => {
  perms(true, true);
  api.put.mockResolvedValue({ success: true, data: { backupEnabled: false, certificateEnabled: false } });
  render(<AlertRuleSwitches />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off Backup issue alerts' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/admin/alert-rules/settings', { backupEnabled: false, certificateEnabled: false }));
  await waitFor(() => expect(screen.getByTestId('rule-backupEnabled')).toHaveTextContent('Off'));
});

test('turning certificate alerts back on sends certificateEnabled true', async () => {
  perms(true, true);
  api.put.mockResolvedValue({ success: true, data: { backupEnabled: true, certificateEnabled: true } });
  render(<AlertRuleSwitches />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on Certificate expiry alerts' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/admin/alert-rules/settings', { backupEnabled: true, certificateEnabled: true }));
});

test('save failure shows an error and keeps the previous state', async () => {
  perms(true, true);
  api.put.mockRejectedValue(new Error('nope'));
  render(<AlertRuleSwitches />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off Backup issue alerts' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('nope');
  expect(screen.getByTestId('rule-backupEnabled')).toHaveTextContent('On');
});

test('load failure shows an error', async () => {
  perms(true, false);
  api.get.mockRejectedValue(new Error('boom'));
  render(<AlertRuleSwitches />);
  expect(await screen.findByRole('alert')).toHaveTextContent('boom');
});
