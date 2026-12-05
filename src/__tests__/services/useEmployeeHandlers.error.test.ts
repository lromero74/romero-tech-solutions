import { renderHook, act } from '@testing-library/react';

jest.mock('../../services/adminService', () => ({
  adminService: { softDeleteUser: jest.fn(), deleteUser: jest.fn() },
}));

import { adminService } from '../../services/adminService';
import { useEmployeeHandlers } from '../../components/admin/shared/handlers/useEmployeeHandlers';

it('surfaces a message when restoring an employee fails', async () => {
  (adminService.softDeleteUser as jest.Mock).mockRejectedValue(new Error('invalid csrf token'));
  const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  const setDialog = jest.fn();
  const { result } = renderHook(() =>
    useEmployeeHandlers({ employeeCRUD: { updateEntity: jest.fn() }, setConfirmationDialog: setDialog, user: null })
  );
  await act(async () => {
    await result.current.handleSoftDeleteEmployee({ id: '1', firstName: 'A', lastName: 'B', softDelete: true });
  });
  const confirm = setDialog.mock.calls[0][0].onConfirm;
  await act(async () => { await confirm(); });
  const last = setDialog.mock.calls[setDialog.mock.calls.length - 1][0];
  expect(last.isOpen).toBe(true);
  expect(last.message).toBe('Could not restore employee: invalid csrf token');
  errSpy.mockRestore();
  logSpy.mockRestore();
});
