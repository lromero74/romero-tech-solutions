import React from 'react';
import { render, act, waitFor } from '@testing-library/react';

jest.mock('../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn() },
  default: { get: jest.fn(), post: jest.fn() },
}));
jest.mock('../../services/adminService', () => ({ adminService: {} }));
jest.mock('../../services/permissionService', () => ({ permissionService: {} }));
jest.mock('../../services/websocketService', () => ({
  websocketService: { on: jest.fn(), off: jest.fn(), connect: jest.fn(), disconnect: jest.fn(), isConnected: () => false },
}));
// No session token: the provider performs no initial fetch/WebSocket work.
jest.mock('../../contexts/EnhancedAuthContext', () => ({
  useEnhancedAuth: () => ({ sessionToken: null }),
}));

import apiService from '../../services/apiService';
import { AdminDataProvider, useAdminData } from '../../contexts/AdminDataContext';

const get = apiService.get as jest.Mock;

let ctx: ReturnType<typeof useAdminData>;
const Probe = () => { ctx = useAdminData(); return null; };

const BUSINESSES = [{ id: 'b1', name: 'Acme', totalFiles: 3, totalStorageBytes: 1024 }];

describe('AdminDataContext.refreshClientFilesData', () => {
  beforeEach(() => {
    get.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  const mount = () => render(<AdminDataProvider><Probe /></AdminDataProvider>);

  it('loads businesses from the existing /admin/client-files/businesses route without setting error', async () => {
    get.mockResolvedValue({ success: true, data: BUSINESSES });
    mount();
    await act(async () => { await ctx.refreshClientFilesData(true); });
    expect(get).toHaveBeenCalledWith('/admin/client-files/businesses');
    expect(get).not.toHaveBeenCalledWith('/admin/client-files/all');
    expect(ctx.clientFilesData).toEqual({ businesses: BUSINESSES, files: [] });
    expect(ctx.error).toBeNull();
  });

  it('does not raise the global error banner when the fetch fails', async () => {
    get.mockRejectedValue(new Error('HTTP 403'));
    mount();
    await act(async () => { await ctx.refreshClientFilesData(true); });
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(ctx.error).toBeNull();
    expect(ctx.clientFilesData).toBeNull();
  });
});
