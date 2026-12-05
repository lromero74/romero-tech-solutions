import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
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
jest.mock('../../../services/adminService', () => ({ adminService: { createServiceRequest: jest.fn() } }));

import { ThemeProvider } from '../../../contexts/ThemeContext';
import AdminServiceRequests from '../../../components/admin/AdminServiceRequests';

const NO_REQUESTS: never[] = []; // stable reference: the component syncs props to state on every identity change

describe('AdminServiceRequests Add Service Request button', () => {
  beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => {}); jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => jest.restoreAllMocks());

  it('is hidden without add.service_requests.enable', () => {
    mockPerms = {};
    render(<ThemeProvider><AdminServiceRequests serviceRequests={NO_REQUESTS} technicians={NO_REQUESTS} serviceRequestStatuses={NO_REQUESTS} closureReasons={NO_REQUESTS} /></ThemeProvider>);
    expect(screen.queryByRole('button', { name: 'Add Service Request' })).toBeNull();
  });

  it('is shown with add.service_requests.enable', () => {
    mockPerms = { 'add.service_requests.enable': true };
    render(<ThemeProvider><AdminServiceRequests serviceRequests={NO_REQUESTS} technicians={NO_REQUESTS} serviceRequestStatuses={NO_REQUESTS} closureReasons={NO_REQUESTS} /></ThemeProvider>);
    expect(screen.getByRole('button', { name: 'Add Service Request' })).toBeInTheDocument();
  });
});
