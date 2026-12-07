import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { FIXTURES } from '../../../test-utils/alertFixtures';
import { ALERT_LAYOUT_STORAGE_KEY } from '../../../hooks/useAlertLayout';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();
jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  default: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a), delete: (...a: unknown[]) => mockDelete(...a) },
  apiService: {},
}));
jest.mock('../../../components/admin/AlertIncidents', () => ({ __esModule: true, default: () => <div data-testid="incidents-stub" /> }));
jest.mock('../../../components/admin/AlertRuleSwitches', () => ({ __esModule: true, default: () => <div data-testid="rules-stub" /> }));
const mockAgentAlerts = jest.fn();
jest.mock('../../../services/agentService', () => ({
  agentService: { getAgentAlerts: (...a: unknown[]) => mockAgentAlerts(...a) },
}));

import AlertHistoryDashboard from '../../../components/admin/AlertHistoryDashboard';
import AgentAlertHistory from '../../../components/admin/agent-details/AlertHistory';

const T = (mins: number) => new Date(Date.now() - mins * 60000).toISOString();
const dashAlerts = () => [
  { ...FIXTURES.confluence, id: 1, triggered_at: T(150), alert_name: 'CPU – High Utilization Alert' },
  { ...FIXTURES.statAnomaly, id: 2, triggered_at: T(100), acknowledged_at: T(50) },
  { ...FIXTURES.healthCheck, id: 3, triggered_at: T(10), alert_name: '[TEST] Reboot' },
];

beforeEach(() => {
  window.localStorage.clear();
  mockGet.mockReset(); mockPost.mockReset(); mockDelete.mockReset(); mockAgentAlerts.mockReset();
  mockGet.mockImplementation((url: string) => Promise.resolve({ data: url.includes('stats') ? { total: 3, active: 2, acknowledged: 1, resolved: 0, by_severity: { low: 0, medium: 0, high: 1, critical: 0 } } : dashAlerts() }));
  mockPost.mockResolvedValue({ data: {} });
  mockDelete.mockResolvedValue({ data: {} });
});

// the dashboard keeps a module-level 30s cache; every test serves identical data so that is harmless
const loadDashboard = () => AlertHistoryDashboard;

describe('AlertHistoryDashboard', () => {
  it('stat tiles: Acknowledged shows an eye (yellow), Resolved shows a check (green), not an X', async () => {
    const Dash = loadDashboard();
    render(<Dash />);
    const stats = await screen.findByTestId('alert-stats');
    const ack = within(stats).getByTestId('stat-icon-acknowledged');
    const res = within(stats).getByTestId('stat-icon-resolved');
    expect(ack).toHaveClass('lucide-eye');
    expect(ack).toHaveClass('text-yellow-400');
    expect(res).toHaveClass('lucide-circle-check-big');
    expect(res).toHaveClass('text-green-400');
    expect(res).not.toHaveClass('lucide-circle-x');
    const values = [
      ['stat-value-active', 'text-red-600', 'dark:text-red-400'],
      ['stat-value-acknowledged', 'text-yellow-600', 'dark:text-yellow-400'],
      ['stat-value-resolved', 'text-green-600', 'dark:text-green-400'],
    ] as const;
    for (const [id, light, dark] of values) {
      const el = within(stats).getByTestId(id);
      expect(el).toHaveClass(light);
      expect(el).toHaveClass(dark);
    }
  });

  it('lists alerts as cards by default with every action still available', async () => {
    const Dash = loadDashboard();
    render(<Dash />);
    await waitFor(() => expect(screen.getAllByTestId('alert-card')).toHaveLength(3));
    expect(screen.getByRole('button', { name: 'Card layout' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('button', { name: /Acknowledge/ })).toHaveLength(2);
    expect(screen.getByRole('button', { name: /Resolve/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Trigger Test Alert/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Show Filters/ })).toBeInTheDocument();
  });

  it.each(['card', 'timeline', 'table'] as const)('%s layout: acknowledge, resolve and delete call the API', async (layout) => {
    window.localStorage.setItem(ALERT_LAYOUT_STORAGE_KEY, layout);
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    const Dash = loadDashboard();
    render(<Dash />);
    await waitFor(() => expect(screen.getAllByTestId(layout === 'card' ? 'alert-card' : layout === 'timeline' ? 'alert-timeline' : 'alert-table-row')).toHaveLength(3));
    if (layout === 'table') {
      for (const row of screen.getAllByTestId('alert-table-row')) fireEvent.click(row.querySelector('button')!);
    }
    fireEvent.click(screen.getByRole('button', { name: /Resolve/ }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/admin/alerts/history/2/resolve', expect.anything()));
    fireEvent.click(screen.getAllByRole('button', { name: /Acknowledge/ })[0]);
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(expect.stringMatching(/\/admin\/alerts\/history\/\d+\/acknowledge/), expect.anything()));
    fireEvent.click(screen.getByRole('button', { name: /Delete/ }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('/admin/alerts/history/3'));
  });

  it('switching layout re-renders and persists the choice', async () => {
    const Dash = loadDashboard();
    render(<Dash />);
    await waitFor(() => expect(screen.getAllByTestId('alert-card')).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Table rows layout' }));
    expect(screen.getAllByTestId('alert-table-row')).toHaveLength(3);
    expect(window.localStorage.getItem(ALERT_LAYOUT_STORAGE_KEY)).toBe('table');
    fireEvent.click(screen.getByRole('button', { name: 'Timeline layout' }));
    expect(screen.getAllByTestId('alert-timeline')).toHaveLength(3);
    expect(window.localStorage.getItem(ALERT_LAYOUT_STORAGE_KEY)).toBe('timeline');
  });

  it('invalid stored layout falls back to card', async () => {
    window.localStorage.setItem(ALERT_LAYOUT_STORAGE_KEY, 'bogus');
    const Dash = loadDashboard();
    render(<Dash />);
    await waitFor(() => expect(screen.getAllByTestId('alert-card')).toHaveLength(3));
  });

  it('navigate-to-agent from a clickable indicator still works', async () => {
    const onNav = jest.fn();
    const Dash = loadDashboard();
    render(<Dash onNavigateToAgent={onNav} />);
    await waitFor(() => expect(screen.getAllByTestId('alert-card')).toHaveLength(3));
    const first = screen.getAllByTestId('alert-card')[0];
    fireEvent.click(within(first).getByRole('button', { name: /technical details/i }));
    fireEvent.click(within(first).getByTestId('alert-indicator'));
    expect(onNav).toHaveBeenCalledWith({ agentId: 'ag-1', resource: 'cpu', timestamp: expect.any(String), indicator: 'Stochastic', alertId: 1 });
  });

  it('mobile structure: header, actions and stats wrap; titles break; no fixed widths; no overflow hiding', async () => {
    const Dash = loadDashboard();
    const { container } = render(<Dash />);
    await waitFor(() => expect(screen.getAllByTestId('alert-card')).toHaveLength(3));
    const header = screen.getByTestId('alert-history-header');
    expect(header.className).toMatch(/flex-wrap/);
    expect(header.className).toMatch(/gap-/);
    expect(screen.getByTestId('alert-history-header-actions').className).toMatch(/flex-wrap/);
    expect(header.querySelector('h1')!.className).toMatch(/break-words/);
    expect(header.firstElementChild!.className).toMatch(/min-w-0/);
    expect(screen.getByTestId('alert-stats').className).toMatch(/grid-cols-2/);
    expect(screen.getByTestId('alert-list').className).toMatch(/min-w-0/);
    for (const b of within(screen.getByTestId('alert-history-header-actions')).getAllByRole('button')) expect(b.className).toMatch(/min-h-\[40px\]/);
    const html = container.innerHTML;
    expect(html).not.toMatch(/ml-4/); // the old nowrap button group offset that forced horizontal overflow
    expect(html).not.toMatch(/overflow-x-hidden/);
    expect(html.match(/(?:^|[\s"])(?:w|min-w)-\[(?!40px\])\d+px\]/)).toBeNull(); // 40px min touch target is the only allowed px size
  });
});

describe('device page AlertHistory', () => {
  const agentAlert = (id: string, over = {}) => ({ ...FIXTURES.agentRule, id, status: 'active', acknowledged_at: null, triggered_at: T(30), created_at: T(30), ...over });
  beforeEach(() => {
    mockAgentAlerts.mockResolvedValue({ success: true, data: { alerts: [agentAlert('a1'), agentAlert('a2', { alert_type: 'disk_high', message: 'Disk almost full', metric_value: 91, threshold_value: 90 })] } });
  });

  it.each(['card', 'timeline', 'table'] as const)('%s layout renders both alerts and keeps the navigate action', async (layout) => {
    window.localStorage.setItem(ALERT_LAYOUT_STORAGE_KEY, layout);
    const nav = jest.fn();
    render(<AgentAlertHistory agentId="ag-1" onNavigateToMetric={nav} />);
    const testId = layout === 'card' ? 'alert-card' : layout === 'timeline' ? 'alert-timeline' : 'alert-table-row';
    await waitFor(() => expect(screen.getAllByTestId(testId)).toHaveLength(2));
    if (layout === 'table') for (const row of screen.getAllByTestId('alert-table-row')) fireEvent.click(row.querySelector('button')!);
    fireEvent.click(screen.getAllByRole('button', { name: /View on chart/ })[0]);
    expect(nav).toHaveBeenCalledWith(expect.any(String), 'cpu');
  });

  it('has the same segmented control and persists changes', async () => {
    render(<AgentAlertHistory agentId="ag-1" />);
    await waitFor(() => expect(screen.getAllByTestId('alert-card')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Timeline layout' }));
    expect(window.localStorage.getItem(ALERT_LAYOUT_STORAGE_KEY)).toBe('timeline');
    expect(screen.getAllByTestId('alert-timeline')).toHaveLength(2);
  });

  it('card click still navigates (previous behaviour) and mobile structure holds', async () => {
    const nav = jest.fn();
    const { container } = render(<AgentAlertHistory agentId="ag-1" onNavigateToMetric={nav} />);
    await waitFor(() => expect(screen.getAllByTestId('alert-card')).toHaveLength(2));
    fireEvent.click(screen.getAllByTestId('alert-card')[0]);
    expect(nav).toHaveBeenCalledTimes(1);
    const html = container.innerHTML;
    expect(html).not.toMatch(/overflow-x-hidden/);
    expect(html.match(/(?:^|[\s"])(?:w|min-w)-\[(?!40px\])\d+px\]/)).toBeNull(); // 40px min touch target is the only allowed px size
    expect(screen.getByTestId('alert-layout-switcher').parentElement!.className).toMatch(/flex-wrap/);
  });
});
