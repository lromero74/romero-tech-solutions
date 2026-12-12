import { describe, it, expect, jest } from '@jest/globals';
import { render, screen, fireEvent } from '@testing-library/react';

jest.mock('../../../../services/agentService', () => ({ __esModule: true, default: {}, agentService: {} }));

import { OSPatchStatus } from '../../../../components/admin/agent-details/OSPatchStatus';
import { PackageManagerStatus } from '../../../../components/admin/agent-details/PackageManagerStatus';

const metrics = {
  patches_available: 1,
  os_patches_data: [{ name: 'kernel', package_manager: 'dnf', current_version: '1', new_version: '2' }],
  package_managers_outdated: 1,
  outdated_packages_data: [{ name: 'left-pad', package_manager: 'npm', installed_version: '1', latest_version: '2' }],
} as any;

const agent = (extra: Record<string, unknown>) =>
  ({ id: 'a1', os_type: 'linux', blockedUpdateManagers: ['dnf', 'npm'], ...extra }) as any;

describe.each([
  ['OSPatchStatus', OSPatchStatus],
  ['PackageManagerStatus', PackageManagerStatus],
] as const)('%s blocked updates', (_name, Component: any) => {
  const pointer = () => screen.queryByRole('button', { name: /maintenance window/i });

  it('points to the maintenance window card when the device offers one', () => {
    const card = document.createElement('div');
    card.id = 'host-maintenance-card';
    card.scrollIntoView = jest.fn();
    document.body.appendChild(card);
    render(<Component latestMetrics={metrics} agentId="a1" agent={agent({ maintenanceWindowAvailable: true })} commands={[]} />);
    fireEvent.click(pointer()!);
    expect(card.scrollIntoView).toHaveBeenCalled();
    card.remove();
  });

  it('says nothing when the device offers no window', () => {
    render(<Component latestMetrics={metrics} agentId="a1" agent={agent({})} commands={[]} />);
    expect(pointer()).toBeNull();
  });

  it('says nothing when no manager is blocked', () => {
    render(<Component latestMetrics={metrics} agentId="a1" agent={agent({ maintenanceWindowAvailable: true, blockedUpdateManagers: [] })} commands={[]} />);
    expect(pointer()).toBeNull();
  });
});
