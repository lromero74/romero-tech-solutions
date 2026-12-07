import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { DeviceUpdateRulesCard } from '../../../../components/admin/agent-details/DeviceUpdateRulesCard';
import { UpdatePackageDialog } from '../../../../components/admin/agent-details/UpdatePackageDialog';
import { PackageManagerStatus } from '../../../../components/admin/agent-details/PackageManagerStatus';
import agentService from '../../../../services/agentService';
import { usePermission } from '../../../../hooks/usePermission';

jest.mock('../../../../hooks/usePermission', () => ({ usePermission: jest.fn() }));
jest.mock('../../../../services/websocketService', () => ({
  websocketService: { onAgentCommandProgress: jest.fn(() => () => {}), onAgentCommandCompleted: jest.fn(() => () => {}) },
}));
jest.mock('../../../../services/agentService', () => ({
  __esModule: true,
  default: { updateDeviceUpdateRules: jest.fn(), requestUpdatePackages: jest.fn() },
}));

const svc = agentService as unknown as { updateDeviceUpdateRules: jest.Mock; requestUpdatePackages: jest.Mock };
const perm = (allowed: boolean) =>
  (usePermission as jest.Mock).mockReturnValue({
    checkPermission: (k: string) => allowed && k === 'modify.device_update_rules.enable',
  });
const agent = (over: Record<string, unknown> = {}) => ({ id: 'a1', blockedUpdateManagers: [], updateBlockHint: null, containersDetected: null, ...over }) as any;
const SUGGESTION = /Containers were detected on this host\. A host dnf update can desync containers/;

beforeEach(() => { jest.clearAllMocks(); });

describe('DeviceUpdateRulesCard', () => {
  it('renders every supported manager checkbox with saved state', () => {
    perm(true);
    render(<DeviceUpdateRulesCard agentId="a1" agent={agent({ blockedUpdateManagers: ['dnf'] })} />);
    expect(screen.getByLabelText('Block dnf updates')).toBeChecked();
    expect(screen.getByLabelText('Block apt updates')).not.toBeChecked();
    expect(screen.getAllByRole('checkbox')).toHaveLength(14);
    expect(screen.getByLabelText(/Hint shown/)).toHaveAttribute('maxLength', '200');
  });

  it('is read-only without the permission', () => {
    perm(false);
    render(<DeviceUpdateRulesCard agentId="a1" agent={agent({ blockedUpdateManagers: ['dnf'], updateBlockHint: 'h' })} />);
    expect(screen.getByLabelText('Block dnf updates')).toBeDisabled();
    expect(screen.getByLabelText(/Hint shown/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save rules' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(svc.updateDeviceUpdateRules).not.toHaveBeenCalled();
  });

  it('saves the expected payload and reports the server result', async () => {
    perm(true);
    const onSaved = jest.fn();
    svc.updateDeviceUpdateRules.mockResolvedValue({ success: true, data: { blockedUpdateManagers: ['dnf'], updateBlockHint: 'Use the host procedure' } });
    render(<DeviceUpdateRulesCard agentId="a1" agent={agent()} onSaved={onSaved} />);
    expect(screen.getByRole('button', { name: 'Save rules' })).toBeDisabled(); // not dirty
    fireEvent.click(screen.getByLabelText('Block dnf updates'));
    fireEvent.change(screen.getByLabelText(/Hint shown/), { target: { value: 'Use the host procedure' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await waitFor(() => expect(svc.updateDeviceUpdateRules).toHaveBeenCalledWith('a1', {
      blocked_update_managers: ['dnf'], update_block_hint: 'Use the host procedure',
    }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ blockedUpdateManagers: ['dnf'], updateBlockHint: 'Use the host procedure' }));
    expect(await screen.findByText('Update rules saved.')).toBeInTheDocument();
  });

  it('sends null for an empty hint and shows server errors as plain text', async () => {
    perm(true);
    svc.updateDeviceUpdateRules.mockRejectedValue(new Error('<img src=x onerror=alert(1)> invalid'));
    const { container } = render(<DeviceUpdateRulesCard agentId="a1" agent={agent({ updateBlockHint: 'old' })} />);
    fireEvent.change(screen.getByLabelText(/Hint shown/), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await waitFor(() => expect(svc.updateDeviceUpdateRules).toHaveBeenCalledWith('a1', { blocked_update_managers: [], update_block_hint: null }));
    expect(await screen.findByRole('alert')).toHaveTextContent('<img src=x onerror=alert(1)> invalid');
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows the container suggestion only when containers detected and dnf not blocked', () => {
    perm(true);
    const { rerender } = render(<DeviceUpdateRulesCard agentId="a1" agent={agent({ containersDetected: true })} />);
    expect(screen.getByText(SUGGESTION)).toBeInTheDocument();
    expect(svc.updateDeviceUpdateRules).not.toHaveBeenCalled(); // suggestion never auto-applies
    expect(screen.getByLabelText('Block dnf updates')).not.toBeChecked();

    rerender(<DeviceUpdateRulesCard agentId="a1" agent={agent({ containersDetected: true, blockedUpdateManagers: ['dnf'] })} />);
    expect(screen.queryByText(SUGGESTION)).toBeNull();
    rerender(<DeviceUpdateRulesCard agentId="a1" agent={agent({ containersDetected: false })} />);
    expect(screen.queryByText(SUGGESTION)).toBeNull();
    rerender(<DeviceUpdateRulesCard agentId="a1" agent={agent({ containersDetected: null })} />);
    expect(screen.queryByText(SUGGESTION)).toBeNull();
  });
});

describe('blocked update message', () => {
  it('UpdatePackageDialog shows the server 409 message, not a generic failure', async () => {
    const msg = "Updates through 'dnf' are blocked on this device by an admin rule. Run the maintenance job";
    const err = Object.assign(new Error(msg), { code: 'UPDATE_MANAGER_BLOCKED', status: 409 });
    svc.requestUpdatePackages.mockRejectedValue(err);
    render(<UpdatePackageDialog agentId="a1" manager="dnf" packages={[]} scope="all" onClose={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /confirm|update|run|start/i, hidden: false }));
    expect(await screen.findByText(msg)).toBeInTheDocument();
    expect(screen.getByText('Update blocked')).toBeInTheDocument();
  });

  it('PackageManagerStatus disables Update all for a blocked manager only', () => {
    const metrics = {
      package_managers_outdated: 2,
      outdated_packages_data: [
        { name: 'curl', package_manager: 'dnf', installed_version: '1', latest_version: '2' },
        { name: 'left-pad', package_manager: 'npm', installed_version: '1', latest_version: '2' },
      ],
    } as any;
    render(<PackageManagerStatus latestMetrics={metrics} agentId="a1" agent={agent({ blockedUpdateManagers: ['dnf'] })} />);
    fireEvent.click(screen.getByText(/outdated package/i, { selector: 'p, button, span' }));
    expect(screen.getByRole('button', { name: /Update all dnf \(blocked\)/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Update all npm' })).toBeEnabled();
    expect(screen.getByText('Blocked')).toBeInTheDocument();
  });
});
