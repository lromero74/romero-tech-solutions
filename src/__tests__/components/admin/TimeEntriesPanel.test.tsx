import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));
jest.mock('../../../services/adminService', () => ({
  adminService: {
    getServiceRequestTimeEntries: jest.fn(),
    addServiceRequestTimeEntry: jest.fn(),
    updateServiceRequestTimeEntry: jest.fn(),
    deleteServiceRequestTimeEntry: jest.fn(),
  },
}));

import { adminService } from '../../../services/adminService';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import TimeEntriesPanel from '../../../components/admin/AdminServiceRequests_Modals/TimeEntriesPanel';

const list = adminService.getServiceRequestTimeEntries as jest.Mock;
const add = adminService.addServiceRequestTimeEntry as jest.Mock;
const upd = adminService.updateServiceRequestTimeEntry as jest.Mock;
const del = adminService.deleteServiceRequestTimeEntry as jest.Mock;
const PERM = 'modify.service_request_time_entries.enable';

const ENTRIES = {
  entries: [
    { id: 'a', start: '2026-07-12T16:00:00.000Z', end: '2026-07-12T17:30:00.000Z', minutes: 90, isManual: true, reason: '<b>forgot</b> timer', technicianName: 'Tech One' },
    { id: 'b', start: '2026-07-13T16:00:00.000Z', end: null, minutes: null, isManual: false, reason: null, technicianName: 'Tech One' },
  ],
};

const renderPanel = (props: Record<string, unknown> = {}) => render(
  <ThemeProvider><TimeEntriesPanel requestId="sr1" {...props} /></ThemeProvider>
);
const fill = (start: string, end: string, reason: string) => {
  fireEvent.change(screen.getByLabelText(/^Start/), { target: { value: start } });
  fireEvent.change(screen.getByLabelText(/^End/), { target: { value: end } });
  fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: reason } });
};

beforeEach(() => { jest.clearAllMocks(); mockPerms = { [PERM]: true }; list.mockResolvedValue(ENTRIES); });

describe('TimeEntriesPanel', () => {
  it('lists entries in Pacific time with a Manual badge; reason is rendered as text, never HTML', async () => {
    renderPanel();
    expect(await screen.findByText(/Jul 12, 2026, 9:00 AM/)).toBeInTheDocument();
    expect(screen.getByText('Manual')).toBeInTheDocument();
    expect(screen.getByText('1h 30m')).toBeInTheDocument();
    expect(screen.getByText(/running/i)).toBeInTheDocument();
    expect(screen.getByText(/<b>forgot<\/b> timer/)).toBeInTheDocument();
    expect(document.querySelector('b')).toBeNull();
    // a running entry cannot be edited or deleted from here
    expect(screen.getAllByRole('button', { name: /^Edit$/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^Delete$/ })).toHaveLength(1);
  });

  it.each([
    ['summer (PDT)', '2026-07-12T09:00', '2026-07-12T10:30', '2026-07-12T16:00:00.000Z', '2026-07-12T17:30:00.000Z'],
    ['winter (PST)', '2026-01-12T09:00', '2026-01-12T10:30', '2026-01-12T17:00:00.000Z', '2026-01-12T18:30:00.000Z'],
    ['across spring-forward', '2026-03-08T01:30', '2026-03-08T03:30', '2026-03-08T09:30:00.000Z', '2026-03-08T10:30:00.000Z'],
  ])('add posts Pacific wall clock as the right UTC instants: %s', async (_n, s, e, us, ue) => {
    add.mockResolvedValue({ id: 'n' });
    const onChanged = jest.fn();
    renderPanel({ onChanged });
    await screen.findByText(/Jul 12, 2026, 9:00 AM/);
    fill(s, e, '  forgot to stop  ');
    fireEvent.click(screen.getByRole('button', { name: 'Add time' }));
    await waitFor(() => expect(add).toHaveBeenCalledWith('sr1', { start: us, end: ue, reason: 'forgot to stop' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(list).toHaveBeenCalledTimes(2); // refetched
  });

  it('validates locally (reason, nonexistent DST time, end before start) without calling the server', async () => {
    renderPanel();
    await screen.findByText(/Jul 12, 2026, 9:00 AM/);
    fill('2026-07-12T09:00', '2026-07-12T10:00', 'ab');
    fireEvent.click(screen.getByRole('button', { name: 'Add time' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/reason/i);
    fill('2026-03-08T02:30', '2026-03-08T03:30', 'valid reason');
    fireEvent.click(screen.getByRole('button', { name: 'Add time' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/does not exist/i);
    fill('2026-07-12T10:00', '2026-07-12T09:00', 'valid reason');
    fireEvent.click(screen.getByRole('button', { name: 'Add time' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/after/i);
    expect(add).not.toHaveBeenCalled();
  });

  it('shows the server error inline and does not report a change', async () => {
    add.mockRejectedValue(new Error('This time overlaps another entry on this request'));
    const onChanged = jest.fn();
    renderPanel({ onChanged });
    await screen.findByText(/Jul 12, 2026, 9:00 AM/);
    fill('2026-07-12T09:00', '2026-07-12T10:00', 'valid reason');
    fireEvent.click(screen.getByRole('button', { name: 'Add time' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/overlaps/);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('edit prefills Pacific wall clock and PUTs; delete needs a reason and sends it', async () => {
    upd.mockResolvedValue({}); del.mockResolvedValue({});
    renderPanel();
    await screen.findByText(/Jul 12, 2026, 9:00 AM/);
    fireEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
    expect(screen.getByLabelText(/^Start/)).toHaveValue('2026-07-12T09:00');
    fireEvent.change(screen.getByLabelText(/^End/), { target: { value: '2026-07-12T11:00' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'fixed end' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(upd).toHaveBeenCalledWith('sr1', 'a', { start: '2026-07-12T16:00:00.000Z', end: '2026-07-12T18:00:00.000Z', reason: 'fixed end' }));

    fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/reason/i);
    expect(del).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'wrong request' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('sr1', 'a', 'wrong request'));
  });

  it('locked (invoice exists): entries still listed, no form or buttons', async () => {
    renderPanel({ locked: true });
    expect(await screen.findByText(/Jul 12, 2026, 9:00 AM/)).toBeInTheDocument();
    expect(screen.getByText(/invoice already exists/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add time' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit$/ })).toBeNull();
    expect(screen.queryByLabelText(/Reason/)).toBeNull();
  });

  it('renders nothing and calls nothing without the permission', () => {
    mockPerms = {};
    const { container } = renderPanel();
    expect(container).toBeEmptyDOMElement();
    expect(list).not.toHaveBeenCalled();
  });
});
