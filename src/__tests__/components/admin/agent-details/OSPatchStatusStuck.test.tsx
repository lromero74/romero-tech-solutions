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
  patches_available: 0,
  security_patches_available: 0,
  patches_require_reboot: false,
  os_patches_data: [],
  distro_upgrade: null,
};

describe('OSPatchStatus stuck-service banner', () => {
  it('shows the reboot banner instead of the generic unknown one', () => {
    render(
      <OSPatchStatus
        latestMetrics={{ ...baseMetrics, patch_scan_ok: false, update_service_stuck: true }}
        agentId="a1"
        agent={{ id: 'a1' } as any}
        commands={[]}
      />
    );
    expect(screen.getByText(/Update service stuck/)).toBeInTheDocument();
    expect(screen.queryByText(/^Patch status unknown/)).not.toBeInTheDocument();
  });

  it('shows no stuck banner without the flag', () => {
    const { queryByText, rerender } = render(
      <OSPatchStatus
        latestMetrics={{ ...baseMetrics, patch_scan_ok: false }}
        agentId="a1"
        agent={{ id: 'a1' } as any}
        commands={[]}
      />
    );
    expect(queryByText(/Update service stuck/)).not.toBeInTheDocument();
    rerender(
      <OSPatchStatus latestMetrics={baseMetrics} agentId="a1" agent={{ id: 'a1' } as any} commands={[]} />
    );
    expect(queryByText(/Update service stuck/)).not.toBeInTheDocument();
  });
});
