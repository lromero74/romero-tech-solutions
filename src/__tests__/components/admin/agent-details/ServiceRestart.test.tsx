import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockRestart = jest.fn<any>();
const mockSetEnabled = jest.fn<any>();
const mockSetAuto = jest.fn<any>();
const mockCheck = jest.fn<any>();
jest.mock('../../../../services/agentService', () => ({
  __esModule: true,
  default: {
    restartService: (...a: any[]) => mockRestart(...a),
    setServiceRestartEnabled: (...a: any[]) => mockSetEnabled(...a),
    setServiceAutoRestartEnabled: (...a: any[]) => mockSetAuto(...a),
  },
}));
jest.mock('../../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => mockCheck(k) }),
}));

import { ServiceMonitoring } from '../../../../components/admin/agent-details/ServiceMonitoring';

const svc = (name: string, status: string) =>
  ({ name, display_name: `Disp ${name}`, status, enabled: true, last_checked: 'x' });
const metrics = (extra: Record<string, unknown> = {}) =>
  ({
    services_monitored: 2, services_running: 1, services_failed: 1,
    services_data: [svc('nginx', 'failed'), svc('cron', 'running')],
    ...extra,
  }) as any;
const device = (on: boolean | undefined, auto?: boolean) =>
  ({ id: 'a1', device_name: 'Box1', serviceRestartEnabled: on, serviceAutoRestartEnabled: auto }) as any;

const renderCard = (props: Record<string, unknown> = {}) =>
  render(<ServiceMonitoring latestMetrics={metrics()} agent={device(true)} commands={[]} onCommandsChanged={jest.fn()} {...props} />);

beforeEach(() => {
  mockRestart.mockReset();
  mockRestart.mockResolvedValue({ success: true, data: { command_id: 'c1', status: 'pending' } });
  mockSetEnabled.mockReset();
  mockSetAuto.mockReset();
  mockCheck.mockReset();
  mockCheck.mockImplementation((k: string) => k === 'execute.service_restart.enable' || k === 'modify.service_auto_restart.enable');
});

const manualSw = () => screen.getByRole('switch', { name: /Allow restarting services/ });
const autoSw = () => screen.getByRole('switch', { name: /Automatically restart critical services/ }) as HTMLInputElement;
const restartBtns = () => screen.queryAllByRole('button', { name: 'Restart' });

describe('restart button visibility', () => {
  it('shows exactly one button, for the non-running service', () => {
    renderCard();
    expect(restartBtns()).toHaveLength(1);
  });
  it('hidden without permission', () => {
    mockCheck.mockReturnValue(false);
    renderCard();
    expect(restartBtns()).toHaveLength(0);
  });
  it.each([false, undefined])('hidden when the device switch is %p', on => {
    renderCard({ agent: device(on) });
    expect(restartBtns()).toHaveLength(0);
  });
  it('hidden when every service is running', () => {
    renderCard({ latestMetrics: metrics({ services_data: [svc('cron', 'running')] }) });
    expect(restartBtns()).toHaveLength(0);
  });
  it('hidden for client view', () => {
    renderCard({ isClient: true });
    expect(restartBtns()).toHaveLength(0);
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
  });
});

describe('restart flow', () => {
  it('does nothing until confirmed, then calls once with the exact service name', async () => {
    renderCard();
    fireEvent.click(restartBtns()[0]);
    expect(mockRestart).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').textContent).toContain('Box1');
    expect(screen.getByRole('dialog').textContent).toContain('Disp nginx');
    fireEvent.click(screen.getByRole('button', { name: 'Restart service' }));
    await waitFor(() => expect(mockRestart).toHaveBeenCalledTimes(1));
    expect(mockRestart).toHaveBeenCalledWith('a1', 'nginx');
  });

  it('cancel sends nothing', () => {
    renderCard();
    fireEvent.click(restartBtns()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockRestart).not.toHaveBeenCalled();
  });

  it('shows the refusal text on error', async () => {
    mockRestart.mockRejectedValue(Object.assign(new Error('x'), { code: 'BUSY' }));
    renderCard();
    fireEvent.click(restartBtns()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Restart service' }));
    expect((await screen.findByRole('alert')).textContent).toContain('already waiting or running');
  });

  it('shows no success until the command completes, then shows the host message', async () => {
    const { rerender } = renderCard();
    fireEvent.click(restartBtns()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Restart service' }));
    await screen.findByText('Waiting for the device to report back.');
    expect(screen.queryByText('nginx is running again')).toBeNull();
    expect(screen.getByRole('button', { name: 'Restarting...' }).hasAttribute('disabled')).toBe(true);
    const cmd = (status: string, stdout: unknown) => [{ id: 'c1', command_type: 'restart_service', command_params: { service: 'nginx' }, status, stdout }];
    rerender(<ServiceMonitoring latestMetrics={metrics()} agent={device(true)} commands={cmd('executing', null) as any} />);
    expect(screen.queryByText('nginx is running again')).toBeNull();
    rerender(<ServiceMonitoring latestMetrics={metrics()} agent={device(true)}
      commands={cmd('completed', JSON.stringify({ status_before: 'failed', status_after: 'running', message: 'nginx is running again' })) as any} />);
    expect((await screen.findByText('nginx is running again')).getAttribute('role')).toBe('status');
  });

  it('shows the real failure text when the command failed', async () => {
    const { rerender } = renderCard();
    fireEvent.click(restartBtns()[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Restart service' }));
    await screen.findByText('Waiting for the device to report back.');
    rerender(<ServiceMonitoring latestMetrics={metrics()} agent={device(true)}
      commands={[{ id: 'c1', command_type: 'restart_service', command_params: { service: 'nginx' }, status: 'failed', stdout: JSON.stringify({ message: 'unit not found' }) }] as any} />);
    expect((await screen.findByText('unit not found')).getAttribute('role')).toBe('alert');
  });
});

describe('device switch', () => {
  it('hidden without permission', () => {
    mockCheck.mockReturnValue(false);
    renderCard();
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
  });
  it('reflects the device value and toggles through the service', async () => {
    mockSetEnabled.mockResolvedValue({ success: true, data: { serviceRestartEnabled: false } });
    renderCard();
    const sw = manualSw() as HTMLInputElement;
    expect(sw.checked).toBe(true);
    fireEvent.click(sw);
    await waitFor(() => expect(mockSetEnabled).toHaveBeenCalledTimes(1));
    expect(mockSetEnabled).toHaveBeenCalledWith('a1', false);
    await waitFor(() => expect((manualSw() as HTMLInputElement).checked).toBe(false));
    expect(restartBtns()).toHaveLength(0);
  });
  it('shows the error and keeps the old value when refused', async () => {
    mockSetEnabled.mockResolvedValue({ success: false, message: 'nope' });
    renderCard({ agent: device(false) });
    fireEvent.click(manualSw());
    expect((await screen.findByRole('alert')).textContent).toBe('nope');
    expect((manualSw() as HTMLInputElement).checked).toBe(false);
  });
});

describe('automatic restart switch', () => {
  it('hidden without its permission (manual switch still shown)', () => {
    mockCheck.mockImplementation((k: string) => k === 'execute.service_restart.enable');
    renderCard();
    expect(screen.queryByRole('switch', { name: /Automatically restart/ })).toBeNull();
    expect(manualSw()).toBeTruthy();
  });
  it('hidden for client view', () => {
    renderCard({ isClient: true });
    expect(screen.queryByRole('switch', { name: /Automatically restart/ })).toBeNull();
  });
  it('is disabled with a hint while the manual switch is off', () => {
    renderCard({ agent: device(false, false) });
    expect(autoSw().disabled).toBe(true);
    expect(screen.getByText('Turn on restarting from the dashboard first.')).toBeTruthy();
    fireEvent.click(autoSw());
    expect(mockSetAuto).not.toHaveBeenCalled();
  });
  it('reflects the device value, enables through the service', async () => {
    mockSetAuto.mockResolvedValue({ success: true, data: { serviceAutoRestartEnabled: true } });
    renderCard({ agent: device(true, false) });
    expect(autoSw().checked).toBe(false);
    expect(autoSw().disabled).toBe(false);
    fireEvent.click(autoSw());
    await waitFor(() => expect(mockSetAuto).toHaveBeenCalledWith('a1', true));
    await waitFor(() => expect(autoSw().checked).toBe(true));
  });
  it('shows the manual-first message on 409 SERVICE_RESTART_DISABLED and keeps the value', async () => {
    mockSetAuto.mockRejectedValue(Object.assign(new Error('x'), { code: 'SERVICE_RESTART_DISABLED' }));
    renderCard({ agent: device(true, false) });
    fireEvent.click(autoSw());
    expect((await screen.findByRole('alert')).textContent).toBe('Turn on restarting from the dashboard first.');
    expect(autoSw().checked).toBe(false);
  });
  it('shows a permission message on 403', async () => {
    mockSetAuto.mockRejectedValue(Object.assign(new Error('x'), { code: 'PERMISSION_DENIED' }));
    renderCard({ agent: device(true, false) });
    fireEvent.click(autoSw());
    expect((await screen.findByRole('alert')).textContent).toContain('do not have permission');
  });
  it('turning the manual switch off visibly turns auto off', async () => {
    mockSetEnabled.mockResolvedValue({ success: true, data: { serviceRestartEnabled: false } });
    renderCard({ agent: device(true, true) });
    expect(autoSw().checked).toBe(true);
    fireEvent.click(manualSw());
    await waitFor(() => expect(autoSw().checked).toBe(false));
    expect(autoSw().disabled).toBe(true);
    // Turning the manual switch back on must not resurrect auto (the server cleared it).
    mockSetEnabled.mockResolvedValue({ success: true, data: { serviceRestartEnabled: true } });
    fireEvent.click(manualSw());
    await waitFor(() => expect(autoSw().disabled).toBe(false));
    expect(autoSw().checked).toBe(false);
  });
  it('never shows auto on while the manual switch is off, even if the payload says so', () => {
    renderCard({ agent: device(false, true) });
    expect(autoSw().checked).toBe(false);
  });
  it('turns auto off by sending false when it is currently on', async () => {
    mockSetAuto.mockResolvedValue({ success: true, data: { serviceAutoRestartEnabled: false } });
    renderCard({ agent: device(true, true) });
    fireEvent.click(autoSw());
    await waitFor(() => expect(mockSetAuto).toHaveBeenCalledWith('a1', false));
    await waitFor(() => expect(autoSw().checked).toBe(false));
  });
});
