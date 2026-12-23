import { apiService } from '../../services/apiService';
import { authService } from '../../services/authService';
import { pushNotificationService } from '../../services/pushNotificationService';

// Virtual: the package is gone. If any code path reached for it again, these
// mocks would hand it a stale token / a failing sign-out and the tests fail.
jest.mock(
  'aws-amplify/auth',
  () => ({
    fetchAuthSession: jest.fn().mockResolvedValue({ tokens: { idToken: 'stale.cognito.jwt' } }),
    signOut: jest.fn().mockRejectedValue(new Error('UserPoolClient does not exist')),
  }),
  { virtual: true }
);

const subscription = {
  endpoint: 'https://example.com/push',
  toJSON: () => ({ endpoint: 'https://example.com/push' }),
  unsubscribe: jest.fn().mockResolvedValue(true),
} as unknown as PushSubscription;

beforeEach(() => {
  localStorage.clear();
  jest.restoreAllMocks();
});

describe('push API calls authenticate with cookie + CSRF only', () => {
  const calls: [string, string, () => Promise<unknown>][] = [
    ['subscribe', 'POST', () => pushNotificationService.sendSubscriptionToServer(subscription)],
    ['unsubscribe', 'DELETE', () => {
      pushNotificationService.subscription = subscription;
      return pushNotificationService.unsubscribe();
    }],
    ['get preferences', 'GET', () => pushNotificationService.getPreferences()],
    ['update preferences', 'PUT', () => pushNotificationService.updatePreferences({})],
    ['test notification', 'POST', () => pushNotificationService.sendTestNotification()],
  ];

  it.each(calls)('%s', async (_name, method, run) => {
    jest.spyOn(apiService, 'getToken').mockResolvedValue('csrf-1');
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    await run();

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(init.method ?? 'GET').toBe(method);
    expect(init.credentials).toBe('include');
    expect(headers['x-csrf-token']).toBe('csrf-1');
    expect(headers).not.toHaveProperty('Authorization');
  });
});

describe('signOut without Cognito', () => {
  it('resolves and still drops leftover Cognito/Amplify storage keys', async () => {
    jest.spyOn(apiService, 'post').mockResolvedValue({ success: true });
    localStorage.setItem('CognitoIdentityServiceProvider.pool.user.idToken', 'x');
    localStorage.setItem('amplify-signin-with-hostedUI', 'y');
    localStorage.setItem('authorName', 'keep');
    localStorage.setItem('admin_authUser', JSON.stringify({ id: 'u1', role: 'admin' }));

    await expect(authService.signOut()).resolves.toBeUndefined();

    expect(localStorage.getItem('CognitoIdentityServiceProvider.pool.user.idToken')).toBeNull();
    expect(localStorage.getItem('amplify-signin-with-hostedUI')).toBeNull();
    expect(localStorage.getItem('authorName')).toBe('keep');
  });
});
