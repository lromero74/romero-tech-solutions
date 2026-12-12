import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockGet = jest.fn();
const mockPut = jest.fn();
jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  default: { get: (...a: unknown[]) => mockGet(...a), post: jest.fn(), delete: jest.fn(), put: jest.fn() },
  apiService: { get: (...a: unknown[]) => mockGet(...a), put: (...a: unknown[]) => mockPut(...a) },
}));
jest.mock('../../../components/admin/AlertIncidents', () => ({ __esModule: true, default: () => <div data-testid="incidents-stub" /> }));
const incSettings = { enabled: false, minSeverity: 'critical', dedupeHours: 24 };
jest.mock('../../../components/admin/AlertConfigurationEditorModal', () => ({ __esModule: true, default: () => null }));
jest.mock('../../../services/agentService', () => ({ agentService: { getAgentAlerts: jest.fn() } }));
const mockPerm = jest.fn();
jest.mock('../../../hooks/usePermission', () => ({ usePermission: () => ({ checkPermission: (k: string) => mockPerm(k) }) }));

import AlertHistoryDashboard from '../../../components/admin/AlertHistoryDashboard';
import AlertConfigurationManager from '../../../components/admin/AlertConfigurationManager';

beforeEach(() => {
  mockGet.mockReset();
  mockPut.mockReset();
  mockPut.mockResolvedValue({ success: true, data: { ...incSettings, enabled: true } });
  mockPerm.mockReset();
  mockPerm.mockReturnValue(true);
  mockGet.mockImplementation((url: string) => {
    if (url === '/admin/alert-incidents/settings') return Promise.resolve({ success: true, data: incSettings });
    if (url === '/admin/alert-rules/settings') return Promise.resolve({ success: true, data: { backupEnabled: true, certificateEnabled: false } });
    if (url === '/admin/alert-rules/statistical') return Promise.resolve({ success: true, data: { enabled: true, sigmaWarn: 3, sigmaCritical: 4 } });
    if (url === '/admin/alert-rules/escalation') return Promise.resolve({ success: true, data: { enabled: false } });
    if (url.includes('stats')) return Promise.resolve({ data: { total: 0, active: 0, acknowledged: 0, resolved: 0, by_severity: { low: 0, medium: 0, high: 0, critical: 0 } } });
    return Promise.resolve({ data: [] });
  });
});

test('Alert History no longer renders the rule switches', async () => {
  render(<AlertHistoryDashboard />);
  await screen.findByTestId('incidents-stub');
  expect(screen.queryByTestId('alert-rule-switches')).toBeNull();
  expect(screen.queryByTestId('incident-settings')).toBeNull();
  expect(mockGet).not.toHaveBeenCalledWith('/admin/alert-rules/settings');
  expect(mockGet).not.toHaveBeenCalledWith('/admin/alert-incidents/settings');
});

test('hint link on Alert History navigates to configuration', async () => {
  const nav = jest.fn();
  render(<AlertHistoryDashboard onNavigateToConfiguration={nav} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Alert Configurations' }));
  expect(nav).toHaveBeenCalledTimes(1);
});

test('Alert Configuration renders the rule, statistical and escalation switches', async () => {
  render(<AlertConfigurationManager />);
  expect(await screen.findByTestId('alert-rule-switches')).toBeInTheDocument();
  expect(await screen.findByTestId('rule-backupEnabled')).toHaveTextContent('On');
  expect(await screen.findByTestId('rule-statistical')).toHaveTextContent('On');
  expect(await screen.findByTestId('rule-escalation')).toHaveTextContent('Off');
  expect(await screen.findByTestId('incident-enabled')).toHaveTextContent('Off');
});

test('permission gating unchanged: no view permission hides switches and skips fetches', async () => {
  mockPerm.mockReturnValue(false);
  render(<AlertConfigurationManager />);
  await screen.findByText('Alert Configurations'); // page itself still renders (list cache may be warm)
  expect(screen.queryByTestId('alert-rule-switches')).toBeNull();
  expect(mockGet).not.toHaveBeenCalledWith('/admin/alert-rules/settings');
  expect(mockGet).not.toHaveBeenCalledWith('/admin/alert-incidents/settings');
});

test('view without manage permission is read-only (no turn on/off buttons)', async () => {
  mockPerm.mockImplementation((k: string) => k === 'view.alert_incidents.enable');
  render(<AlertConfigurationManager />);
  await screen.findByTestId('rule-backupEnabled');
  expect(screen.queryByRole('button', { name: /Turn (on|off) Backup/ })).toBeNull();
});

test('incident settings: manage permission can toggle via the same endpoint; view-only has no controls', async () => {
  mockPerm.mockImplementation((k: string) => k === 'view.alert_incidents.enable');
  const { unmount } = render(<AlertConfigurationManager />);
  await screen.findByTestId('incident-enabled');
  expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
  unmount();
  mockPerm.mockReturnValue(true);
  render(<AlertConfigurationManager />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
  await waitFor(() => expect(mockPut).toHaveBeenCalledWith('/admin/alert-incidents/settings', { ...incSettings, enabled: true }));
  await waitFor(() => expect(screen.getByTestId('incident-enabled')).toHaveTextContent('On'));
});
