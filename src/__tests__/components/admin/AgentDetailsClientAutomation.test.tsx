import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/agentService', () => ({
  agentService: {
    getAgent: jest.fn(async () => ({ success: true, data: { id: 'a1', device_name: 'host', device_type: 'server', os_type: 'linux', status: 'online', business_id: 'b', is_active: true, monitoring_enabled: true, created_at: new Date().toISOString() } })),
    getAgentMetricsHistory: jest.fn(async () => ({ success: true, data: { metrics: [] } })),
    getAgentAlerts: jest.fn(async () => ({ success: true, data: { alerts: [] } })),
    getAgentCommands: jest.fn(async () => ({ success: true, data: { commands: [] } })),
    getAgentPolicies: jest.fn(async () => ({ success: true, data: { policies: [
      { id: 'p1', assignment_id: 'as1', policy_name: 'Nightly', assignment_type: 'direct', enabled: true, policy_type: 'script_execution', execution_mode: 'manual', assigned_at: '2026-01-01T00:00:00Z' },
    ] } })),
  },
}));
jest.mock('../../../services/automationService', () => ({
  automationService: {
    listPolicies: jest.fn(async () => ({ success: true, data: { policies: [] } })),
    listScripts: jest.fn(async () => ({ success: true, data: { scripts: [] } })),
    getExecutionHistory: jest.fn(async () => ({ success: true, data: { executions: [] } })),
  },
}));
jest.mock('../../../services/websocketService', () => ({ websocketService: { onAgentMetricsChange: jest.fn(() => jest.fn()) } }));
let mockRole = 'executive';
jest.mock('../../../contexts/EnhancedAuthContext', () => ({ useEnhancedAuth: () => ({ authUser: { role: mockRole, businessId: 'b' } }) }));
let mockDenied: string[] = [];
jest.mock('../../../hooks/usePermission', () => ({ usePermission: () => ({ checkPermission: (key: string) => !mockDenied.includes(key) }) }));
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

import { automationService } from '../../../services/automationService';
import AgentDetails from '../../../components/admin/AgentDetails';

/** Lets the component's pending loads settle so their state updates happen inside act. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const openPoliciesTab = async () => {
  render(<AgentDetails agentId="a1" onBack={jest.fn()} />);
  await screen.findByRole('tablist');
  await settle();
  fireEvent.click(screen.getByRole('tab', { name: /polic/i }));
  await settle();
};

describe('AgentDetails policies tab: staff-only automation data', () => {
  beforeEach(() => { jest.clearAllMocks(); mockDenied = []; });

  it('staff load the library and the execution history', async () => {
    mockRole = 'executive';
    await openPoliciesTab();
    await waitFor(() => expect(automationService.getExecutionHistory).toHaveBeenCalled());
    expect(automationService.listPolicies).toHaveBeenCalled();
    expect(automationService.listScripts).toHaveBeenCalled();
  });

  it('client users never call the automation endpoints, which refuse them', async () => {
    mockRole = 'client';
    await openPoliciesTab();
    await waitFor(() => expect(screen.getByRole('tab', { name: /polic/i })).toHaveAttribute('aria-selected', 'true'));
    expect(automationService.listPolicies).not.toHaveBeenCalled();
    expect(automationService.listScripts).not.toHaveBeenCalled();
    expect(automationService.getExecutionHistory).not.toHaveBeenCalled();
  });
});

describe('AgentDetails policies tab: buttons match what the server allows', () => {
  const assign = () => screen.queryByRole('button', { name: /assign policy/i });
  const remove = () => screen.queryByTitle(/remove policy assignment/i);
  beforeEach(() => { mockRole = 'manager'; mockDenied = []; });

  it('offers both with manage and execute', async () => {
    await openPoliciesTab();
    expect(assign()).toBeInTheDocument();
    expect(remove()).toBeInTheDocument();
  });

  it('hides both without the manage permission, even for someone who manages agents', async () => {
    mockDenied = ['manage.automation_policies.enable'];
    await openPoliciesTab();
    expect(assign()).toBeNull();
    expect(remove()).toBeNull();
  });

  it('hides only Assign without the execute permission', async () => {
    mockDenied = ['execute.automation_policies.enable'];
    await openPoliciesTab();
    expect(assign()).toBeNull();
    expect(remove()).toBeInTheDocument();
  });
});
