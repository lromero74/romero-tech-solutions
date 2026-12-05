/**
 * T4 — EmployeeSelfProfileModal renders ONLY allowlisted self-edit fields
 * (spec §1.4, allowlist §1.3) and submits a PUT payload free of privileged keys.
 *
 * NON-MASKING: adminService is mocked ONLY at the transport edge; assertions
 * run against the REAL payload object passed to updateUser. RED (pre-build):
 * FAILS — component does not exist.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/adminService', () => ({
  adminService: {
    getUsers: jest.fn(),
    updateUser: jest.fn(),
  },
}));

jest.mock('../../../contexts/EnhancedAuthContext', () => {
  // Stable identity across renders — mirrors the production context value.
  const stableUser = { id: 'emp-self-1', email: 'self@example.com', name: 'Self User' };
  return {
    useEnhancedAuth: () => ({
      user: stableUser,
      refreshUser: jest.fn(),
    }),
  };
});

import EmployeeSelfProfileModal from '../../../components/admin/AdminEmployees_Modals/EmployeeSelfProfileModal';
import { adminService } from '../../../services/adminService';

const mockedGetUsers = adminService.getUsers as jest.MockedFunction<typeof adminService.getUsers>;
const mockedUpdateUser = adminService.updateUser as jest.MockedFunction<typeof adminService.updateUser>;

const SELF_RECORD = {
  id: 'emp-self-1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'self@example.com',
  phone: '5551234567',
  pronouns: 'she/her/hers',
  roles: ['technician'],
  isActive: true,
};

describe('EmployeeSelfProfileModal (T4)', () => {
  beforeEach(() => {
    // Realistic URL context so RoleBasedStorage can determine the role (no 'could not determine role' warning).
    window.history.pushState({}, '', '/employee');
    jest.clearAllMocks();
    mockedGetUsers.mockResolvedValue({ users: [SELF_RECORD], pagination: {} } as never);
    mockedUpdateUser.mockResolvedValue({ id: 'emp-self-1' } as never);
  });

  it('renders allowlisted fields and NO roles/status/date/ID controls', async () => {
    render(<EmployeeSelfProfileModal isOpen onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByLabelText('First name')).toBeInTheDocument();
    });

    // Allowlisted (exact labels — emergency-contact fields carry their own prefix)
    expect(screen.getByLabelText('Last name')).toBeInTheDocument();
    expect(screen.getByLabelText('Phone')).toBeInTheDocument();
    expect(screen.getByLabelText('Preferred pronouns')).toBeInTheDocument();

    // Privileged — must be absent
    expect(screen.queryByLabelText(/role/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/employee number/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/hire date/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/termination date/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/employment status/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/leave/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/active/i)).not.toBeInTheDocument();
  });

  it('submits a PUT payload containing no privileged keys', async () => {
    render(<EmployeeSelfProfileModal isOpen onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByLabelText('First name')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Augusta' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(mockedUpdateUser).toHaveBeenCalled();
    });

    const [userId, payload] = mockedUpdateUser.mock.calls[0] as [string, Record<string, unknown>];
    expect(userId).toBe('emp-self-1');
    for (const key of [
      'role', 'roles', 'isActive', 'employeeStatus', 'terminationDate',
      'hireDate', 'employeeNumber', 'isOnVacation', 'isOutSick',
      'isOnOtherLeave', 'closeActiveSessions', 'businessId', 'businessName',
      'department', 'jobTitle',
    ]) {
      expect(payload).not.toHaveProperty(key);
    }
    expect(payload.firstName).toBe('Augusta');
  });

  it('includes address.street2 in the save payload (no data loss)', async () => {
    const RECORD_WITH_STREET2 = {
      ...SELF_RECORD,
      address: {
        street: '123 Main St',
        street2: 'Apt 4B',
        city: 'Tampa',
        state: 'FL',
        zipCode: '33601',
        country: 'USA',
      },
    };
    mockedGetUsers.mockResolvedValue({ users: [RECORD_WITH_STREET2], pagination: {} } as never);
    render(<EmployeeSelfProfileModal isOpen onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByLabelText('Address line 2')).toBeInTheDocument();
    });
    expect(screen.getByLabelText('Address line 2')).toHaveValue('Apt 4B');

    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(mockedUpdateUser).toHaveBeenCalled();
    });

    const [, payload] = mockedUpdateUser.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.address).toMatchObject({ street2: 'Apt 4B' });
  });
});
