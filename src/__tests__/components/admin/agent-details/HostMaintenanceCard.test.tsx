import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const mockRun = jest.fn<any>();
const mockCheck = jest.fn<any>();
jest.mock('../../../../services/agentService', () => ({
  __esModule: true,
  default: { runMaintenanceWindow: (...args: any[]) => mockRun(...args) },
  agentService: { runMaintenanceWindow: (...args: any[]) => mockRun(...args) },
}));
jest.mock('../../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => mockCheck(k) }),
}));

import { HostMaintenanceCard } from '../../../../components/admin/agent-details/HostMaintenanceCard';

const device = (extra: Record<string, unknown> = {}) =>
  ({ id: 'a1', maintenanceWindowAvailable: true, maintenanceWindowDryRun: true, ...extra }) as any;

const run = (n: number, extra: Record<string, unknown> = {}, result: Record<string, unknown> = {}) => ({
  id: `c${n}`,
  command_type: 'run_maintenance_window',
  command_params: { dry_run: false },
  status: 'completed',
  created_at: `2026-12-0${n}T10:00:00Z`,
  stdout: JSON.stringify({ mode: 'run', exit_code: 0, duration_s: 125, log_tail: `log ${n}`, ...result }),
  ...extra,
}) as any;

const renderCard = (props: Record<string, unknown> = {}) =>
  render(<HostMaintenanceCard agentId="a1" agent={device()} commands={[]} {...props} />);

beforeEach(() => {
  mockRun.mockReset();
  mockRun.mockResolvedValue({ success: true, data: { command_id: 'x', status: 'pending' } });
  mockCheck.mockReset();
  mockCheck.mockImplementation((k: string) => k === 'execute.maintenance_window.enable');
});

describe('HostMaintenanceCard visibility', () => {
  it.each([undefined, null, false, 'true'])('renders nothing when available is %p', value => {
    const { container } = renderCard({ agent: device({ maintenanceWindowAvailable: value }) });
    expect(container.firstChild).toBeNull();
  });

  it('offers Preview only when the host declared a dry run', () => {
    renderCard({ agent: device({ maintenanceWindowDryRun: false }) });
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Run' })).toBeTruthy();
  });
});

describe('HostMaintenanceCard actions', () => {
  it('runs a preview without a confirmation', async () => {
    const onCommandsChanged = jest.fn();
    renderCard({ onCommandsChanged });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(mockRun).toHaveBeenCalledWith('a1', { dryRun: true }));
    await waitFor(() => expect(onCommandsChanged).toHaveBeenCalled());
  });

  it('asks for confirmation before a real run, and Cancel sends nothing', () => {
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toMatch(/declared/i);
    expect(dialog.textContent).toMatch(/offline/i);
    expect(dialog.textContent).toMatch(/returns/i);
    expect(mockRun).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('sends the real run once confirmed', async () => {
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Run maintenance' }));
    await waitFor(() => expect(mockRun).toHaveBeenCalledWith('a1', { dryRun: false }));
    expect(mockRun).toHaveBeenCalledTimes(1);
  });

  it('is disabled without the permission', () => {
    mockCheck.mockReturnValue(false);
    renderCard();
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Preview' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('is disabled while a run is already queued or executing', () => {
    renderCard({ commands: [run(1, { status: 'executing', stdout: null })] });
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says a second person has to approve when the host requires it', () => {
    renderCard({ agent: device({ maintenanceWindowRequiresApproval: true }) });
    expect(screen.getByText(/needs approval from a second person/i)).toBeTruthy();
  });

  it.each([
    ['MAINTENANCE_WINDOW_UNAVAILABLE', /no longer reports/i],
    ['MAINTENANCE_WINDOW_BUSY', /already waiting or running/i],
  ])('explains a %s refusal', async (code, text) => {
    mockRun.mockRejectedValue(Object.assign(new Error('raw'), { code, status: 409 }));
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(text);
  });
});

describe('HostMaintenanceCard recent runs', () => {
  it('shows the five newest runs with duration and exit code, ignoring other commands', () => {
    const commands = [1, 2, 3, 4, 5, 6, 7].map(n => run(n));
    commands.push({ ...run(8), command_type: 'reboot_host' });
    renderCard({ commands });
    const items = screen.getAllByTestId('maintenance-run');
    expect(items).toHaveLength(5);
    expect(items[0].textContent).toContain('log 7');
    expect(items[0].textContent).toContain('2m 5s');
    expect(items[0].textContent).toContain('exit 0');
    expect(items.some(i => i.textContent?.includes('log 8'))).toBe(false);
  });

  it('renders the log tail as plain text, never as markup', () => {
    const { container } = renderCard({ commands: [run(1, {}, { log_tail: '<img src=x onerror=alert(1)>', exit_code: 3 })] });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
  });

  it('survives a result that is not JSON', () => {
    renderCard({ commands: [run(1, { stdout: 'not json {', status: 'failed', error_message: 'boom' })] });
    expect(screen.getByTestId('maintenance-run').textContent).toContain('boom');
  });
});
