import { clearAuthKeys } from '../../utils/clearAuthKeys';

describe('clearAuthKeys', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('removes auth-pattern keys and keeps unrelated state', () => {
    localStorage.setItem('admin_sessionToken', 'tok');
    localStorage.setItem('authUser', '{}');
    localStorage.setItem('mfaVerified', 'true');
    localStorage.setItem('CognitoIdentityServiceProvider.pool.user.idToken', 'x');
    localStorage.setItem('amplify-auth-pool', 'y');
    localStorage.setItem('serviceScheduler.draft', 'do not lose');
    localStorage.setItem('theme', 'dark');

    clearAuthKeys(localStorage);

    expect(localStorage.getItem('admin_sessionToken')).toBeNull();
    expect(localStorage.getItem('authUser')).toBeNull();
    expect(localStorage.getItem('mfaVerified')).toBeNull();
    expect(localStorage.getItem('CognitoIdentityServiceProvider.pool.user.idToken')).toBeNull();
    expect(localStorage.getItem('amplify-auth-pool')).toBeNull();
    expect(localStorage.getItem('serviceScheduler.draft')).toBe('do not lose');
    expect(localStorage.getItem('theme')).toBe('dark');
  });

  it('does not touch lookalike keys (explicit allowlist, not a substring match)', () => {
    localStorage.setItem('authorName', 'keep');
    localStorage.setItem('authenticationTutorialSeen', 'keep');
    localStorage.setItem('sessionReplayOptOut', 'keep');
    localStorage.setItem('client_selectedAgentId', 'keep');
    localStorage.setItem('admin_sessionToken', 'tok');
    localStorage.setItem('client_authUser', '{}');

    clearAuthKeys(localStorage);

    expect(localStorage.getItem('authorName')).toBe('keep');
    expect(localStorage.getItem('authenticationTutorialSeen')).toBe('keep');
    expect(localStorage.getItem('sessionReplayOptOut')).toBe('keep');
    expect(localStorage.getItem('client_selectedAgentId')).toBe('keep');
    expect(localStorage.getItem('admin_sessionToken')).toBeNull();
    expect(localStorage.getItem('client_authUser')).toBeNull();
  });

  it('scopes the wipe to the storage it is given', () => {
    sessionStorage.setItem('sessionToken', 'tok');
    sessionStorage.setItem('wizard.step', '3');
    localStorage.setItem('sessionToken', 'tok');

    clearAuthKeys(sessionStorage);

    expect(sessionStorage.getItem('sessionToken')).toBeNull();
    expect(sessionStorage.getItem('wizard.step')).toBe('3');
    expect(localStorage.getItem('sessionToken')).toBe('tok');
  });
});
