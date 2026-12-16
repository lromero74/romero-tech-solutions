import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { OSPatchStatus } from '../../../../components/admin/agent-details/OSPatchStatus';

jest.mock('../../../../services/agentService', () => ({
  agentService: {
    requestRebootHost: jest.fn(),
    requestRefreshPatches: jest.fn(),
    requestUpgradeDistro: jest.fn(),
  },
}));

const baseMetrics: any = {
  patches_available: 3,
  security_patches_available: 1,
  patches_require_reboot: true,
  os_patches_data: [{ name: 'Safari', package_manager: 'softwareupdate' }],
  distro_upgrade: null,
};

describe('OSPatchStatus unknown-scan banner', () => {
  it('flags unknown instead of clean when the scan never completed', () => {
    render(
      <OSPatchStatus
        latestMetrics={{ ...baseMetrics, patch_scan_ok: false, patch_scan_at: '2026-12-15T14:00:00Z' }}
        agentId="a1"
        agent={{ id: 'a1' } as any}
        commands={[]}
      />
    );
    expect(screen.getByText(/Patch status unknown/)).toBeInTheDocument();
    // Carried last-knowns stay visible for context.
    expect(screen.getByText(/Reboot Status:/)).toBeInTheDocument();
  });

  it('shows no unknown banner for a completed scan', () => {
    const { queryByText } = render(
      <OSPatchStatus
        latestMetrics={{ ...baseMetrics, patch_scan_ok: true, patch_scan_at: '2026-12-15T15:00:00Z' }}
        agentId="a1"
        agent={{ id: 'a1' } as any}
        commands={[]}
      />
    );
    expect(queryByText(/Patch status unknown/)).not.toBeInTheDocument();
  });

  it('shows no unknown banner for legacy agents without the flag', () => {
    const { queryByText } = render(
      <OSPatchStatus latestMetrics={baseMetrics} agentId="a1" agent={{ id: 'a1' } as any} commands={[]} />
    );
    expect(queryByText(/Patch status unknown/)).not.toBeInTheDocument();
  });

  it('never renders clean verdicts under the unknown banner', () => {
    render(
      <OSPatchStatus
        latestMetrics={{
          ...baseMetrics,
          patches_available: 0,
          security_patches_available: 0,
          patches_require_reboot: false,
          os_patches_data: [],
          patch_scan_ok: false,
          patch_scan_at: '2026-12-15T14:00:00Z',
        }}
        agentId="a1"
        agent={{ id: 'a1' } as any}
        commands={[]}
      />
    );
    expect(screen.getByText(/Patch status unknown/)).toBeInTheDocument();
    expect(screen.queryByText(/System is up to date/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No security updates pending/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No restart needed/)).not.toBeInTheDocument();
  });
});
