import { apiService } from '../../services/apiService';
import { RoleBasedStorage } from '../../utils/roleBasedStorage';

// No module mocks here: this test drives the REAL apiService with a stubbed
// fetch so it can assert the exact headers/body that leave the browser.
function mockFetchOk(body: unknown = {}) {
  return jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
  } as Response);
}

beforeEach(() => {
  localStorage.clear();
  jest.restoreAllMocks();
});

describe('apiService cookie auth (bug-sweep H1)', () => {
  it('sends no Authorization header even when a legacy token is stored', async () => {
    // Raw unprefixed write: this is exactly what getAuthHeaders() resolves
    // today (role resolution falls through to the bare key on unknown paths).
    localStorage.setItem('sessionToken', 'legacy-token');
    const fetchSpy = mockFetchOk({ success: true });

    await apiService.get('/auth/validate-session');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe('include');
    expect(init.headers).not.toMatchObject({ Authorization: expect.anything() });
    expect(JSON.stringify(init.headers)).not.toContain('Bearer');
  });

  it('still clears local session state on a 401', async () => {
    RoleBasedStorage.setItem('authUser', JSON.stringify({ id: 'u1', role: 'admin' }), 'admin');
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      headers: new Headers(),
      json: async () => ({ success: false, message: 'expired' }),
    } as Response);

    await expect(apiService.get('/auth/validate-session')).rejects.toThrow();
    expect(RoleBasedStorage.getItem('sessionToken', 'admin')).toBeNull();
  });
});
