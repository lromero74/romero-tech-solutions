import { apiService } from '../../services/apiService';
import { authService } from '../../services/authService';
import { RoleBasedStorage } from '../../utils/roleBasedStorage';

jest.mock('../../services/apiService', () => ({
  apiService: { get: jest.fn(), post: jest.fn() },
}));
jest.mock('aws-amplify/auth', () => ({ signOut: jest.fn().mockResolvedValue(undefined) }));

const mockedPost = apiService.post as jest.Mock;

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
});

describe('cookie session migration (bug-sweep H1)', () => {
  it('changePassword authenticates via the session cookie, not a stored token', async () => {
    mockedPost.mockResolvedValue({ success: true });
    const fetchSpy = jest.spyOn(global, 'fetch');

    const result = await authService.changePassword('old-pass', 'new-pass-123');

    expect(result).toEqual({ success: true });
    expect(mockedPost).toHaveBeenCalledWith('/auth/change-password', {
      currentPassword: 'old-pass',
      newPassword: 'new-pass-123',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('signOut ends the backend session without a token body and clears storage', async () => {
    RoleBasedStorage.setItem('authUser', JSON.stringify({ id: 'u1', role: 'admin' }), 'admin');
    mockedPost.mockResolvedValue({ success: true });

    await authService.signOut();

    expect(mockedPost).toHaveBeenCalledWith('/auth/logout', {});
    expect(RoleBasedStorage.getItem('authUser', 'admin')).toBeNull();
  });
});
