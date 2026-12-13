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
  api.get.mockResolvedValue({ success: true, data: { backupEnabled: true, certificateEnabled: false, offlineEnabled: true } });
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
  api.put.mockResolvedValue({ success: true, data: { backupEnabled: false, certificateEnabled: false, offlineEnabled: true } });
  render(<AlertRuleSwitches />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off Backup issue alerts' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/admin/alert-rules/settings', { backupEnabled: false, certificateEnabled: false, offlineEnabled: true }));
  await waitFor(() => expect(screen.getByTestId('rule-backupEnabled')).toHaveTextContent('Off'));
});

test('device offline switch shows state and toggling sends the full 3-key body', async () => {
  perms(true, true);
  api.put.mockResolvedValue({ success: true, data: { backupEnabled: true, certificateEnabled: false, offlineEnabled: false } });
  render(<AlertRuleSwitches />);
  expect(await screen.findByTestId('rule-offlineEnabled')).toHaveTextContent('On');
  fireEvent.click(screen.getByRole('button', { name: 'Turn off Device went offline' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/admin/alert-rules/settings', { backupEnabled: true, certificateEnabled: false, offlineEnabled: false }));
  await waitFor(() => expect(screen.getByTestId('rule-offlineEnabled')).toHaveTextContent('Off'));
});

test('turning certificate alerts back on sends certificateEnabled true', async () => {
  perms(true, true);
  api.put.mockResolvedValue({ success: true, data: { backupEnabled: true, certificateEnabled: true, offlineEnabled: true } });
  render(<AlertRuleSwitches />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on Certificate expiry alerts' }));
  await waitFor(() => expect(api.put).toHaveBeenCalledWith('/admin/alert-rules/settings', { backupEnabled: true, certificateEnabled: true, offlineEnabled: true }));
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

describe('statistical alerting switch', () => {
  const STAT = '/admin/alert-rules/statistical';
  const withStat = (stat: unknown) =>
    api.get.mockImplementation(((url: string) => Promise.resolve(url === STAT
      ? { success: true, data: stat }
      : { success: true, data: { backupEnabled: true, certificateEnabled: true, offlineEnabled: true } })) as never);

  test('shows state and no controls without manage permission', async () => {
    perms(true, false);
    withStat({ enabled: true, sigmaWarn: 3, sigmaCritical: 4 });
    render(<AlertRuleSwitches />);
    expect(await screen.findByTestId('rule-statistical')).toHaveTextContent('On');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Warning sigma')).toBeNull();
  });

  test('toggle PUTs enabled flipped with the sigma values', async () => {
    perms(true, true);
    withStat({ enabled: true, sigmaWarn: 3, sigmaCritical: 4 });
    api.put.mockResolvedValue({ success: true, data: { enabled: false, sigmaWarn: 3, sigmaCritical: 4 } });
    render(<AlertRuleSwitches />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off statistical alerting' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(STAT, { enabled: false, sigmaWarn: 3, sigmaCritical: 4 }));
    await waitFor(() => expect(screen.getByTestId('rule-statistical')).toHaveTextContent('Off'));
  });

  test('sigma save is disabled for out-of-range values and sends numbers when valid', async () => {
    perms(true, true);
    withStat({ enabled: true, sigmaWarn: 3, sigmaCritical: 4 });
    api.put.mockResolvedValue({ success: true, data: { enabled: true, sigmaWarn: 3.5, sigmaCritical: 5 } });
    render(<AlertRuleSwitches />);
    const warn = await screen.findByLabelText('Warning sigma');
    const save = screen.getByRole('button', { name: 'Save sigma thresholds' });
    fireEvent.change(warn, { target: { value: '2' } });
    expect(save).toBeDisabled();
    fireEvent.change(warn, { target: { value: '3.5' } });
    fireEvent.change(screen.getByLabelText('Critical sigma'), { target: { value: '9' } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Critical sigma'), { target: { value: '5' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(STAT, { enabled: true, sigmaWarn: 3.5, sigmaCritical: 5 }));
  });
});

describe('alert escalation master switch', () => {
  const ESC = '/admin/alert-rules/escalation';
  const withEsc = (esc: unknown) =>
    api.get.mockImplementation(((url: string) => (url === ESC
      ? (esc === 'fail' ? Promise.reject(new Error('x')) : Promise.resolve({ success: true, data: esc }))
      : Promise.resolve({ success: true, data: { backupEnabled: true, certificateEnabled: true, offlineEnabled: true } }))) as never);

  test('shows Off without controls when lacking manage permission', async () => {
    perms(true, false);
    withEsc({ enabled: false });
    render(<AlertRuleSwitches />);
    expect(await screen.findByTestId('rule-escalation')).toHaveTextContent('Off');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('toggle PUTs enabled true and shows On', async () => {
    perms(true, true);
    withEsc({ enabled: false });
    api.put.mockResolvedValue({ success: true, data: { enabled: true } });
    render(<AlertRuleSwitches />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on alert escalation' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(ESC, { enabled: true }));
    await waitFor(() => expect(screen.getByTestId('rule-escalation')).toHaveTextContent('On'));
  });

  test('read failure fails safe: shown Off and no toggle offered', async () => {
    perms(true, true);
    withEsc('fail');
    render(<AlertRuleSwitches />);
    expect(await screen.findByTestId('rule-escalation')).toHaveTextContent('Off');
    expect(screen.queryByRole('button', { name: /alert escalation/ })).toBeNull();
  });
});
