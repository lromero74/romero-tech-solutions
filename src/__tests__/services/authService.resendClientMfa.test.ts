// The client MFA resend route requires the mfaResendToken that the login step
// returns after the password check (security fix: it used to trust a bare
// email). signIn must surface that token on the MFA_REQUIRED error and
// resendClientMfaCode must send it through apiService (CSRF + base URL).
import { authService } from '../../services/authService';
import { apiService } from '../../services/apiService';

describe('client MFA resend binding', () => {
  afterEach(() => jest.restoreAllMocks());

  it('signIn surfaces mfaResendToken on the MFA_REQUIRED error', async () => {
    jest.spyOn(apiService, 'post').mockResolvedValue({
      success: true, requiresMfa: true, userType: 'client',
      email: 'v@example.com', mfaEmail: 'v@example.com', mfaResendToken: 'tok-123',
    });
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(
      authService.signIn({ email: 'v@example.com', password: 'x', loginType: 'client' } as never)
    ).rejects.toMatchObject({ message: 'MFA_REQUIRED', mfaResendToken: 'tok-123' });
  });

  it('resendClientMfaCode posts email + token via apiService without a session', async () => {
    const post = jest.spyOn(apiService, 'post').mockResolvedValue({ success: true });
    await authService.resendClientMfaCode('v@example.com', 'tok-123');
    expect(post).toHaveBeenCalledWith(
      '/auth/resend-client-mfa',
      { email: 'v@example.com', mfaResendToken: 'tok-123' },
      { skipAuth: true }
    );
  });

  it('resendClientMfaCode surfaces server rejection (expired token)', async () => {
    jest.spyOn(apiService, 'post').mockRejectedValue(new Error('Your sign-in session has expired. Please sign in again.'));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(authService.resendClientMfaCode('v@example.com', 'old')).rejects.toThrow(/expired/);
  });
});
