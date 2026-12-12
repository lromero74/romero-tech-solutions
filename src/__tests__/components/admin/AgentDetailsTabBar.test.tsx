import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/agentService', () => ({
  agentService: {
    getAgent: jest.fn(async () => ({ success: true, data: { id: 'a1', device_name: 'host', device_type: 'server', os_type: 'linux', status: 'online', business_id: 'b', is_active: true, monitoring_enabled: true, created_at: new Date().toISOString() } })),
    getAgentMetricsHistory: jest.fn(async () => ({ success: true, data: { metrics: [] } })),
    getAgentAlerts: jest.fn(async () => ({ success: true, data: { alerts: [] } })),
    getAgentCommands: jest.fn(async () => ({ success: true, data: { commands: [] } })),
    getAgentPolicies: jest.fn(async () => ({ success: true, data: { policies: [] } })),
  },
}));
jest.mock('../../../services/automationService', () => ({
  automationService: { getPolicies: jest.fn(async () => ({ success: true, data: [] })), getScripts: jest.fn(async () => ({ success: true, data: [] })), getAgentExecutionHistory: jest.fn(async () => ({ success: true, data: [] })) },
}));
jest.mock('../../../services/websocketService', () => ({ websocketService: { onAgentMetricsChange: jest.fn(() => jest.fn()) } }));
jest.mock('../../../contexts/EnhancedAuthContext', () => ({ useEnhancedAuth: () => ({ authUser: { role: 'executive' } }) }));
jest.mock('../../../hooks/usePermission', () => ({ usePermission: () => ({ checkPermission: () => true }) }));
jest.mock('../../../hooks/useOlderMetricsHistory', () => ({ useOlderMetricsHistory: () => ({ older: [], loadOlder: jest.fn(), isLoading: false, exhausted: true, failed: false, coverageStartMs: null, earliestAvailableMs: null }) }));
jest.mock('../../../components/admin/MetricsChartECharts', () => ({ __esModule: true, default: () => null }));
jest.mock('../../../components/admin/MetricsChartECharts/hooks/useSharedChartSettings', () => ({
  useSharedChartSettings: () => ({ linkSettings: true, toggleLinkSettings: jest.fn(), hasUserDefaults: () => false, revertToSystemDefaults: jest.fn(), saveAsUserDefaults: jest.fn() }),
}));
jest.mock('../../../components/admin/agent-details', () => {
  const N = () => null;
  return { CurrentMetrics: N, SystemEventLogs: N, DiskHealthStatus: N, OSPatchStatus: N, PackageManagerStatus: N, HardwareTemperature: N, NetworkConnectivity: N, SecurityStatus: N, FailedLoginAttempts: N, ServiceMonitoring: N, BackupStatus: N, MaintenanceWindow: N, OSEndOfLifeStatus: N, DeviceUpdateRulesCard: N, HostMaintenanceCard: N, CommandDetailsDialog: N, HealthChecksTab: N, TrendsTab: N };
});
jest.mock('../../../components/admin/agent-details/AssetInventory', () => ({ __esModule: true, default: () => null }));
jest.mock('../../../components/admin/agent-details/AlertHistory', () => ({ __esModule: true, default: () => null }));
jest.mock('../../../components/admin/modals/ExecutionDetailsModal', () => ({ __esModule: true, default: () => null }));

import AgentDetails from '../../../components/admin/AgentDetails';

const setDims = (el: HTMLElement, o: { sl: number; cw: number; sw: number }) => {
  Object.defineProperty(el, 'scrollLeft', { configurable: true, value: o.sl });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: o.cw });
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: o.sw });
};

describe('AgentDetails tab bar scroll affordance', () => {
  const scrollSpy = jest.fn();
  beforeEach(() => {
    scrollSpy.mockClear();
    (HTMLElement.prototype as any).scrollIntoView = scrollSpy;
  });
  afterEach(() => { delete (HTMLElement.prototype as any).scrollIntoView; });

  it('shows an aria-hidden, pointer-events-none, fade (not sm:hidden) while more tabs are off-screen and hides it at the end', async () => {
    render(<AgentDetails agentId="a1" onBack={jest.fn()} />);
    const bar = await screen.findByRole('tablist');
    setDims(bar, { sl: 0, cw: 300, sw: 700 });
    fireEvent.scroll(bar);
    const fade = await screen.findByTestId('tabbar-fade');
    expect(fade).toHaveAttribute('aria-hidden', 'true');
    expect(fade).toHaveClass('pointer-events-none');
    expect(fade).not.toHaveClass('sm:hidden');
    setDims(bar, { sl: 400, cw: 300, sw: 700 });
    fireEvent.scroll(bar);
    await waitFor(() => expect(screen.queryByTestId('tabbar-fade')).toBeNull());
  });

  it('scrolls the active tab into view (inline nearest) when the tab changes', async () => {
    render(<AgentDetails agentId="a1" onBack={jest.fn()} />);
    await screen.findByRole('tablist');
    scrollSpy.mockClear();
    fireEvent.click(screen.getAllByRole('tab')[6]);
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ inline: 'nearest', block: 'nearest' }));
    expect(screen.getAllByRole('tab')[6]).toHaveAttribute('aria-selected', 'true');
  });

  it('does not throw when scrollIntoView is undefined (jsdom)', async () => {
    delete (HTMLElement.prototype as any).scrollIntoView;
    render(<AgentDetails agentId="a1" onBack={jest.fn()} />);
    await screen.findByRole('tablist');
    expect(() => fireEvent.click(screen.getAllByRole('tab')[2])).not.toThrow();
  });
});
