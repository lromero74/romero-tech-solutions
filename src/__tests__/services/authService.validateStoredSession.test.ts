import { authService } from '../../services/authService';
import { apiService } from '../../services/apiService';
import { RoleBasedStorage } from '../../utils/roleBasedStorage';

jest.mock('../../services/apiService', () => ({
  apiService: { get: jest.fn() },
}));

const mockedGet = apiService.get as jest.Mock;
const SESSION_KEYS = ['sessionToken', 'user', 'authUser', 'authTimestamp', 'mfaVerified'];

function seedSession() {
  RoleBasedStorage.setItem('sessionToken', 'tok-123', 'admin');
  RoleBasedStorage.setItem('user', JSON.stringify({ id: 'u1' }), 'admin');
  RoleBasedStorage.setItem('authUser', JSON.stringify({ id: 'u1', role: 'admin' }), 'admin');
  RoleBasedStorage.setItem('authTimestamp', Date.now().toString(), 'admin');
  RoleBasedStorage.setItem('mfaVerified', 'true', 'admin');
}

function readSession(): Record<string, string | null> {
  return Object.fromEntries(SESSION_KEYS.map((k) => [k, RoleBasedStorage.getItem(k, 'admin')]));
}

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
});

describe('authService.validateStoredSession (bug-sweep H2)', () => {
  it('returns true and keeps local state when the server honors the session', async () => {
    seedSession();
    mockedGet.mockResolvedValue({ success: true });

    await expect(authService.validateStoredSession()).resolves.toBe(true);

    expect(mockedGet).toHaveBeenCalledWith('/auth/validate-session');
    expect(readSession().sessionToken).toBe('tok-123');
  });

  it('returns false and clears local state when the server rejects with 401', async () => {
    seedSession();
    mockedGet.mockRejectedValue({ status: 401, message: 'Unauthorized' });

    await expect(authService.validateStoredSession()).resolves.toBe(false);

    expect(readSession()).toEqual({
      sessionToken: null,
      user: null,
      authUser: null,
      authTimestamp: null,
      mfaVerified: null,
    });
  });

  it('keeps local state when the server is unreachable (heartbeat re-checks later)', async () => {
    seedSession();
    mockedGet.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(authService.validateStoredSession()).resolves.toBe(true);

    expect(readSession().sessionToken).toBe('tok-123');
  });

  it('keeps local state on a transient 500 (heartbeat re-checks later)', async () => {
    seedSession();
    mockedGet.mockRejectedValue({ status: 500, message: 'Server error' });

    await expect(authService.validateStoredSession()).resolves.toBe(true);

    expect(readSession().sessionToken).toBe('tok-123');
  });
});
