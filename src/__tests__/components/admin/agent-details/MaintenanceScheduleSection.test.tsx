import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';

const mockList = jest.fn<any>();
const mockSchedule = jest.fn<any>();
const mockCancel = jest.fn<any>();
jest.mock('../../../../services/agentService', () => ({
  __esModule: true,
  default: {
    listScheduledMaintenanceRuns: (...a: any[]) => mockList(...a),
    scheduleMaintenanceRun: (...a: any[]) => mockSchedule(...a),
    cancelScheduledMaintenanceRun: (...a: any[]) => mockCancel(...a),
  },
}));

import { MaintenanceScheduleSection } from '../../../../components/admin/agent-details/MaintenanceScheduleSection';

const NOW = new Date(Math.floor(Date.now() / 60000) * 60000);
const MIN = 60 * 1000;
const localValue = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const at = (ms: number) => localValue(new Date(NOW.getTime() + ms));

const row = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, agent_device_id: 'a1', run_at: new Date(NOW.getTime() + 60 * MIN).toISOString(), dry_run: false,
  status, reason: 'Patch night', outcome_note: null, created_at: NOW.toISOString(), ...extra,
});

const renderIt = async (dry = true) => {
  const utils = render(<MaintenanceScheduleSection agentId="a1" dryRunSupported={dry} />);
  await waitFor(() => expect(mockList).toHaveBeenCalled());
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  return utils;
};

const fill = (ms: number, reason = 'Monthly patching') => {
  fireEvent.change(screen.getByLabelText(/date and time/i), { target: { value: at(ms) } });
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: reason } });
};
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));

beforeEach(() => {
  mockList.mockReset().mockResolvedValue({ success: true, data: [] });
  mockSchedule.mockReset().mockResolvedValue({ success: true, data: row('n1', 'queued') });
  mockCancel.mockReset().mockResolvedValue({ success: true });
});

describe('MaintenanceScheduleSection form', () => {
  it('offers Preview only when the host supports a dry run', async () => {
    const { unmount } = await renderIt(true);
    expect(screen.getByLabelText('Preview')).toBeTruthy();
    unmount();
    await renderIt(false);
    expect(screen.queryByLabelText('Preview')).toBeNull();
  });

  it.each([
    ['in the past', -60 * MIN, 'Monthly patching', /past/i],
    ['under 2 minutes ahead', 1 * MIN, 'Monthly patching', /at least 2 minutes/i],
    ['over 90 days ahead', 91 * 24 * 60 * MIN, 'Monthly patching', /90 days/i],
    ['with a short reason', 60 * MIN, 'ab', /at least 3/i],
    ['with a too-long reason', 60 * MIN, 'x'.repeat(501), /at most 500/i],
  ])('rejects a time/reason %s without calling the API', async (_n, ms, reason, msg) => {
    await renderIt();
    fill(ms, reason);
    submit();
    expect((await screen.findByRole('alert')).textContent).toMatch(msg);
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('shows a live reason counter and the local time with its zone', async () => {
    await renderIt();
    fill(60 * MIN, 'hello');
    expect(screen.getByTestId('reason-counter').textContent).toBe('5/500');
    expect(screen.getByText(/^Runs at /).textContent).toMatch(/Runs at .*\d/);
  });

  it('sends ISO UTC, trimmed reason and the Preview flag, then refreshes the list', async () => {
    await renderIt();
    fill(60 * MIN, '  Monthly patching  ');
    fireEvent.click(screen.getByLabelText('Preview'));
    const calls = mockList.mock.calls.length;
    submit();
    await waitFor(() => expect(mockSchedule).toHaveBeenCalledTimes(1));
    expect(mockSchedule).toHaveBeenCalledWith('a1', {
      run_at: new Date(NOW.getTime() + 60 * MIN).toISOString(),
      dry_run: true,
      reason: 'Monthly patching',
    });
    await waitFor(() => expect(mockList.mock.calls.length).toBe(calls + 1));
    expect((await screen.findByRole('status')).textContent).toMatch(/Scheduled for/);
  });

  it('sends dry_run false for Run', async () => {
    await renderIt();
    fill(60 * MIN);
    submit();
    await waitFor(() => expect((mockSchedule.mock.calls[0] as any[])[1].dry_run).toBe(false));
  });

  it('shows the server error text', async () => {
    mockSchedule.mockRejectedValue(new Error('Another run is already scheduled within 30 minutes of that time.'));
    await renderIt();
    fill(60 * MIN);
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('within 30 minutes');
  });

  it('does not double-submit', async () => {
    let release: (v: unknown) => void = () => {};
    mockSchedule.mockReturnValue(new Promise((r) => { release = r; }));
    await renderIt();
    fill(60 * MIN);
    submit();
    submit();
    expect(mockSchedule).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Schedule' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { release({ success: true }); });
  });

  it('explains muting, missed runs and failure alerts', async () => {
    await renderIt();
    const note = screen.getByText(/mutes alerts/i).textContent ?? '';
    expect(note).toMatch(/30 minutes/);
    expect(note).toMatch(/not retried/);
    expect(note).toMatch(/Failures raise an alert/);
  });
});

describe('MaintenanceScheduleSection list', () => {
  it('shows the empty state', async () => {
    await renderIt();
    expect(screen.getByText('No scheduled runs.')).toBeTruthy();
  });

  it('renders each status badge and the outcome note for failed and missed rows', async () => {
    mockList.mockResolvedValue({
      success: true,
      data: [
        row('1', 'queued'), row('2', 'dispatched'), row('3', 'done'),
        row('4', 'failed', { outcome_note: 'exit 3' }), row('5', 'missed', { outcome_note: 'host offline' }),
        row('6', 'cancelled', { dry_run: true }),
      ],
    });
    await renderIt();
    const badges = screen.getAllByTestId('status-badge').map((b) => b.textContent);
    expect(badges).toEqual(['queued', 'dispatched', 'done', 'failed', 'missed', 'cancelled']);
    expect(screen.getByText('exit 3')).toBeTruthy();
    expect(screen.getByText('host offline')).toBeTruthy();
    expect(screen.getAllByTestId('scheduled-run')[5].textContent).toMatch(/preview/);
  });

  it('offers Cancel only on queued rows, confirms, then deletes by id', async () => {
    mockList.mockResolvedValue({ success: true, data: [row('q/1', 'queued'), row('d1', 'done'), row('f1', 'failed')] });
    await renderIt();
    const items = screen.getAllByTestId('scheduled-run');
    expect(within(items[1]).queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(within(items[2]).queryByRole('button', { name: 'Cancel' })).toBeNull();
    fireEvent.click(within(items[0]).getByRole('button', { name: 'Cancel' }));
    expect(mockCancel).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel run' }));
    await waitFor(() => expect(mockCancel).toHaveBeenCalledWith('a1', 'q/1'));
  });

  it('keeping the run sends nothing', async () => {
    mockList.mockResolvedValue({ success: true, data: [row('q1', 'queued')] });
    await renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Keep it' }));
    expect(mockCancel).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a server refusal when cancelling', async () => {
    mockList.mockResolvedValue({ success: true, data: [row('q1', 'queued')] });
    mockCancel.mockRejectedValue(new Error('Only a run that has not been dispatched can be cancelled.'));
    await renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel run' }));
    expect((await screen.findByRole('alert')).textContent).toContain('not been dispatched');
  });

  it('renders hostile strings as text', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    mockList.mockResolvedValue({ success: true, data: [row('1', 'failed', { reason: evil, outcome_note: evil }), row('2', evil as any)] });
    const { container } = await renderIt();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getAllByText(evil).length).toBeGreaterThanOrEqual(3);
  });
});
