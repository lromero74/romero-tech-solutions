import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RemediationButton } from '../../../../components/admin/agent-details/RemediationButton';
import { SecurityStatus } from '../../../../components/admin/agent-details/SecurityStatus';
import type { AgentDevice, AgentMetric } from '../../../../services/agentService';

let mockPerms: string[] = ['manage.security_actions.enable'];
jest.mock('../../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => mockPerms.includes(k) }),
}));
jest.mock('../../../../contexts/ClientLanguageContext', () => ({
  useOptionalClientLanguage: () => ({ t: (_k: string, _p: unknown, f: string) => f }),
}));
const mockRequest = jest.fn();
const mockGetCommands = jest.fn();
jest.mock('../../../../services/agentService', () => ({
  agentService: {
    requestSecurityAction: (...a: unknown[]) => mockRequest(...a),
    getAgentCommands: (...a: unknown[]) => mockGetCommands(...a),
  },
}));
let wsCb: ((u: unknown) => void) | null = null;
jest.mock('../../../../services/websocketService', () => ({
  websocketService: { onAgentCommandCompleted: (cb: (u: unknown) => void) => { wsCb = cb; return () => { wsCb = null; }; } },
}));

const fresh = new Date().toISOString();
const mk = (o: Partial<AgentDevice> = {}) => ({
  id: 'a1', device_name: 'Louis-Mac', os_type: 'darwin', os_version: 'macOS 15', agent_version: '1.35.0',
  status: 'online', last_heartbeat: fresh, ...o,
}) as unknown as AgentDevice;

beforeEach(() => {
  mockPerms = ['manage.security_actions.enable'];
  mockRequest.mockReset();
  mockGetCommands.mockReset();
  wsCb = null;
});

describe('RemediationButton', () => {
  it('is hidden without permission, for clients, offline, and unsupported OS', () => {
    mockPerms = [];
    const { rerender, container } = render(<RemediationButton id="firewall.enable" agent={mk()} isClient={false} />);
    expect(container).toBeEmptyDOMElement();
    mockPerms = ['manage.security_actions.enable'];
    rerender(<RemediationButton id="firewall.enable" agent={mk()} isClient={true} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<RemediationButton id="firewall.enable" agent={mk({ status: 'offline' })} isClient={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('remediation-offline')).toBeInTheDocument();
    rerender(<RemediationButton id="native_av.enable" agent={mk()} isClient={false} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows hint instead of button on old agents for Debian Linux', () => {
    render(<RemediationButton id="firewall.enable" agent={mk({ os_type: 'linux', os_version: 'Ubuntu 24.04', agent_version: '1.35.1' })} isClient={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Needs a newer agent')).toBeInTheDocument();
  });

  it('hides button when an identical command is pending', () => {
    const commands = [{ command_type: 'security_action', status: 'pending', command_params: { capability: 'firewall', action: 'enable' } }] as never;
    render(<RemediationButton id="firewall.enable" agent={mk()} commands={commands} isClient={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('remediation-pending')).toBeInTheDocument();
  });

  it('cancel and Escape do nothing', () => {
    render(<RemediationButton id="firewall.enable" agent={mk()} isClient={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Firewall' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent('Louis-Mac');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Enable Firewall' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('firewall confirm text mentions outbound-only; SSH note only on Linux', () => {
    const { unmount } = render(<RemediationButton id="firewall.enable" agent={mk()} isClient={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Firewall' }));
    expect(screen.getByRole('dialog')).toHaveTextContent(/only make outbound connections/);
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/SSH/);
    unmount();
    render(<RemediationButton id="firewall.enable" agent={mk({ os_type: 'linux', os_version: 'Ubuntu', agent_version: '1.35.2' })} isClient={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Firewall' }));
    expect(screen.getByRole('dialog')).toHaveTextContent(/SSH access is preserved/);
  });

  it('double-click on Confirm queues once, then reports success via websocket', async () => {
    let resolve!: (v: unknown) => void;
    mockRequest.mockReturnValue(new Promise((r) => { resolve = r; }));
    const onChanged = jest.fn();
    render(<RemediationButton id="firewall.enable" agent={mk()} isClient={false} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Firewall' }));
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await act(async () => { resolve({ success: true, data: { command_id: 'cmd-12345678' } }); });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith('a1', { capability: 'firewall', action: 'enable' });
    expect(screen.getByRole('status')).toHaveTextContent(/Queued/);
    act(() => { wsCb?.({ command_id: 'cmd-12345678', status: 'completed' }); });
    expect(screen.getByRole('status')).toHaveTextContent(/completed/);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it('renders failure text as plain text, not HTML', async () => {
    mockRequest.mockResolvedValue({ success: false, message: '<img src=x onerror=alert(1)> denied' });
    const { container } = render(<RemediationButton id="firewall.enable" agent={mk()} isClient={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Firewall' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('<img src=x onerror=alert(1)> denied');
    expect(container.querySelector('img')).toBeNull();
  });

  it('reports the agent error when the command fails', async () => {
    mockRequest.mockResolvedValue({ success: true, data: { command_id: 'c2' } });
    render(<RemediationButton id="firewall.enable" agent={mk()} isClient={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Firewall' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('status')).toBeInTheDocument());
    act(() => { wsCb?.({ command_id: 'c2', status: 'failed', error: 'socketfilterfw exited 1' }); });
    expect(screen.getByRole('alert')).toHaveTextContent('socketfilterfw exited 1');
  });
});

describe('SecurityStatus remediation placement', () => {
  const metrics = {
    security_products_count: 1, antivirus_installed: true, antivirus_enabled: true,
    antivirus_up_to_date: true, firewall_enabled: false, security_issues_count: 1, security_data: [],
  } as unknown as AgentMetric;

  it.each([
    ['darwin', 'macOS 15', '1.35.0'],
    ['linux', 'Fedora Linux 43', '1.35.0'],
    ['linux', 'Ubuntu 24.04', '1.35.2'],
  ])('shows Enable Firewall next to the finding for staff on %s (%s)', (os_type, os_version, agent_version) => {
    render(<SecurityStatus latestMetrics={metrics} agent={mk({ os_type, os_version, agent_version })} isClient={false} />);
    expect(screen.getAllByRole('button', { name: 'Enable Firewall' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Firewall is not active')).toBeInTheDocument();
  });

  it('shows no controls for a client', () => {
    render(<SecurityStatus latestMetrics={metrics} agent={mk()} isClient={true} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows no controls without the permission', () => {
    mockPerms = [];
    render(<SecurityStatus latestMetrics={metrics} agent={mk()} isClient={false} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('still renders for operators when no security products were detected (previously hidden)', () => {
    render(<SecurityStatus latestMetrics={{ ...metrics, security_products_count: 0, antivirus_installed: false } as unknown as AgentMetric} agent={mk()} isClient={false} />);
    expect(screen.getAllByRole('button', { name: 'Enable Firewall' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole('button', { name: 'Install ClamAV' }).length).toBeGreaterThanOrEqual(1);
  });

  it('shows the cannot-enable hint for disabled AV on macOS', () => {
    render(<SecurityStatus latestMetrics={{ ...metrics, antivirus_enabled: false } as unknown as AgentMetric} agent={mk()} isClient={false} />);
    expect(screen.getByText('Cannot be enabled remotely on this OS')).toBeInTheDocument();
  });
});
