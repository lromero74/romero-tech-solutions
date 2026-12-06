import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn() },
  default: {},
}));
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: () => true }),
}));

import { apiService } from '../../../services/apiService';
import AdminPermissionAuditLog from '../../../components/admin/AdminPermissionAuditLog';

const get = apiService.get as jest.Mock;
let fetchSpy: jest.SpyInstance;

const ENTRY = {
  id: 1, employee_id: 7, employee_name: 'Eve Admin', employee_email: 'eve@x.co',
  permission_key: 'view.thing.enable', result: 'granted', ip_address: null, user_agent: null,
  created_at: '2026-12-06T10:00:00Z',
};

describe('AdminPermissionAuditLog API access', () => {
  beforeEach(() => {
    get.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => {}); // component logs expected failures
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation((() => Promise.reject(new Error('bare fetch'))) as never);
  });
  afterEach(() => { fetchSpy.mockRestore(); jest.restoreAllMocks(); });

  it('loads entries through apiService, never a bare fetch', async () => {
    get.mockResolvedValue({ auditLogs: [ENTRY] });
    render(<AdminPermissionAuditLog />);
    await waitFor(() => expect(screen.getAllByText('Eve Admin').length).toBeGreaterThan(0));
    expect(get).toHaveBeenCalledWith('/admin/permission-audit-log');
    expect(fetchSpy).not.toHaveBeenCalledWith(expect.stringMatching(/^\/api/), expect.anything());
  });

  it('shows the server error message', async () => {
    get.mockRejectedValue(new Error('Boom from server'));
    render(<AdminPermissionAuditLog />);
    expect(await screen.findByText(/Boom from server/)).toBeInTheDocument();
  });

  it('shows a clear error (not a JSON parse error) for a non-JSON response', async () => {
    get.mockRejectedValue(new SyntaxError("Unexpected token '<', \"<!doctype \"... is not valid JSON"));
    render(<AdminPermissionAuditLog />);
    expect(await screen.findByText(/unexpected response from the server/i)).toBeInTheDocument();
    expect(screen.queryByText(/doctype/)).not.toBeInTheDocument();
  });
});
