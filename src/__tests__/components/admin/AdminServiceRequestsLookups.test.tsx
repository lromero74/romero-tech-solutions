import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: () => true }),
}));
jest.mock('../../../contexts/EnhancedAuthContext', () => ({ useEnhancedAuth: () => ({ user: null }) }));
jest.mock('../../../contexts/AdminDataContext', () => ({
  useAdminData: () => ({ businesses: [], clients: [], serviceLocations: [] }),
}));
jest.mock('../../../utils/roleBasedStorage', () => ({ RoleBasedStorage: { getItem: () => null, setItem: jest.fn(), removeItem: jest.fn() } }));
jest.mock('../../../services/apiService', () => ({ __esModule: true, default: { get: jest.fn().mockResolvedValue({ success: true, data: [] }), post: jest.fn() } }));
jest.mock('../../../services/websocketService', () => ({
  websocketService: { connect: jest.fn(), disconnect: jest.fn(), on: jest.fn(), off: jest.fn(), subscribe: jest.fn(), unsubscribe: jest.fn(), isConnected: () => false, onEntityDataChange: jest.fn(() => jest.fn()), onServiceRequestChange: jest.fn(() => jest.fn()) },
}));
const mockLookups = jest.fn();
jest.mock('../../../services/adminService', () => ({ adminService: { getServiceRequestLookups: (...a: any[]) => mockLookups(...a) } }));
jest.mock('../../../components/admin/AdminServiceRequests_Modals/AddServiceRequestModal', () => ({
  __esModule: true,
  default: (p: any) => <div data-testid="add-modal" data-show={String(p.show)}>{(p.urgencyLevels || []).map((u: any) => u.name).join(',')}|{(p.priorityLevels || []).map((u: any) => u.name).join(',')}</div>,
}));

import { ThemeProvider } from '../../../contexts/ThemeContext';
import AdminServiceRequests from '../../../components/admin/AdminServiceRequests';

const NONE: never[] = [];
const renderIt = () => render(<ThemeProvider><AdminServiceRequests serviceRequests={NONE} technicians={NONE} serviceRequestStatuses={NONE} closureReasons={NONE} /></ThemeProvider>);

describe('AdminServiceRequests add-modal lookups', () => {
  beforeEach(() => { mockLookups.mockReset(); jest.spyOn(console, 'error').mockImplementation(() => {}); jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => jest.restoreAllMocks());

  it('loads lookups once when the modal opens and passes them down', async () => {
    mockLookups.mockResolvedValue({ urgencyLevels: [{ id: 'u1', name: 'Normal' }], priorityLevels: [{ id: 'p1', name: 'Medium' }] });
    renderIt();
    expect(mockLookups).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Add Service Request' }));
    await waitFor(() => expect(screen.getByTestId('add-modal')).toHaveTextContent('Normal|Medium'));
    expect(mockLookups).toHaveBeenCalledTimes(1);
  });

  it('falls back to empty lists (defaults) when loading fails', async () => {
    mockLookups.mockRejectedValue(new Error('nope'));
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'Add Service Request' }));
    await waitFor(() => expect(mockLookups).toHaveBeenCalled());
    expect(screen.getByTestId('add-modal')).toHaveTextContent('|');
    expect(screen.getByTestId('add-modal').textContent).toBe('|');
  });
});
