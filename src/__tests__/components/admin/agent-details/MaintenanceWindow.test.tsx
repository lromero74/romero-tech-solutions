import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MaintenanceWindow, windowState } from '../../../../components/admin/agent-details/MaintenanceWindow';
import { maintenanceWindowService } from '../../../../services/maintenanceWindowService';
import { usePermission } from '../../../../hooks/usePermission';

jest.mock('../../../../services/maintenanceWindowService', () => ({
  maintenanceWindowService: { list: jest.fn(), create: jest.fn(), cancel: jest.fn() },
}));
jest.mock('../../../../hooks/usePermission', () => ({ usePermission: jest.fn() }));

const svc = maintenanceWindowService as jest.Mocked<typeof maintenanceWindowService>;
const perms = (view: boolean, manage: boolean) =>
  (usePermission as jest.Mock).mockReturnValue({
    checkPermission: (k: string) => (k === 'view.maintenance_windows.enable' ? view : k === 'manage.maintenance_windows.enable' ? manage : false),
  });
const hr = (h: number) => new Date(Date.now() + h * 3600000).toISOString();

beforeEach(() => { jest.clearAllMocks(); svc.list.mockResolvedValue([]); });

test('windowState boundaries', () => {
  const w = { starts_at: '2026-12-06T10:00:00Z', ends_at: '2026-12-06T12:00:00Z' };
  expect(windowState(w, Date.parse('2026-12-06T09:59:59Z'))).toBe('upcoming');
  expect(windowState(w, Date.parse('2026-12-06T10:00:00Z'))).toBe('active');
  expect(windowState(w, Date.parse('2026-12-06T12:00:00Z'))).toBe('upcoming');
});

test('renders nothing without view permission and does not fetch', () => {
  perms(false, false);
  const { container } = render(<MaintenanceWindow agentId="a1" />);
  expect(container).toBeEmptyDOMElement();
  expect(svc.list).not.toHaveBeenCalled();
});

test('viewer sees windows with state but no controls', async () => {
  perms(true, false);
  svc.list.mockResolvedValue([{ id: 'w1', agent_device_id: 'a1', starts_at: hr(-1), ends_at: hr(1), reason: 'Patching' }]);
  render(<MaintenanceWindow agentId="a1" />);
  expect(await screen.findByTestId('mw-state')).toHaveTextContent('Active');
  expect(screen.getByText(/Patching/)).toBeInTheDocument();
  expect(screen.queryByText('Cancel')).toBeNull();
  expect(screen.queryByText('Schedule maintenance')).toBeNull();
});

test('manager can cancel and schedule (reason sent as plain text)', async () => {
  perms(true, true);
  svc.list.mockResolvedValue([{ id: 'w1', agent_device_id: 'a1', starts_at: hr(2), ends_at: hr(3), reason: '<img src=x>' }]);
  render(<MaintenanceWindow agentId="a1" />);
  expect(await screen.findByText(/<img src=x>/)).toBeInTheDocument(); // text, not markup
  fireEvent.click(screen.getByText('Cancel'));
  await waitFor(() => expect(svc.cancel).toHaveBeenCalledWith('w1'));

  fireEvent.change(screen.getByLabelText('Starts'), { target: { value: '2030-01-01T10:00' } });
  fireEvent.change(screen.getByLabelText('Ends'), { target: { value: '2030-01-01T12:00' } });
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Patch Tuesday' } });
  fireEvent.click(screen.getByText('Schedule maintenance'));
  await waitFor(() => expect(svc.create).toHaveBeenCalled());
  expect(svc.create.mock.calls[0][0]).toMatchObject({ agent_device_id: 'a1', reason: 'Patch Tuesday' });
});

test('client-side validation: end before start', async () => {
  perms(true, true);
  render(<MaintenanceWindow agentId="a1" />);
  await screen.findByTestId('mw-empty');
  fireEvent.change(screen.getByLabelText('Starts'), { target: { value: '2030-01-01T12:00' } });
  fireEvent.change(screen.getByLabelText('Ends'), { target: { value: '2030-01-01T10:00' } });
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'abc' } });
  fireEvent.click(screen.getByText('Schedule maintenance'));
  expect(await screen.findByRole('alert')).toHaveTextContent('End must be after start');
  expect(svc.create).not.toHaveBeenCalled();
});
