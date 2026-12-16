import { startSubscriptionUpgrade } from '../../services/subscriptionService';
import { pushNotificationService } from '../../services/pushNotificationService';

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

describe('push/subscription cookie auth (bug-sweep H1)', () => {
  it('startSubscriptionUpgrade sends no Authorization header (cookie authenticates)', async () => {
    mockFetchOk({ success: true, checkout_url: 'https://checkout.stripe.com/c/pay/cs_test_123', session_id: 's1' });
    const redirect = jest.fn();

    await startSubscriptionUpgrade({
      apiBaseUrl: 'http://localhost:3001/api',
      targetTier: 'subscribed',
      redirect,
    });

    const [, init] = (global.fetch as jest.Mock).mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe('include');
    expect(JSON.stringify(init.headers)).not.toContain('Bearer');
    expect(redirect).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_123');
  });

  it('sendSubscriptionToServer attaches the CSRF token for cookie sessions', async () => {
    const { apiService } = await import('../../services/apiService');
    jest.spyOn(apiService, 'getToken').mockResolvedValue('csrf-1');
    const fetchSpy = mockFetchOk({});
    const subscription = { toJSON: () => ({ endpoint: 'https://example.com/push' }) } as unknown as PushSubscription;

    await pushNotificationService.sendSubscriptionToServer(subscription);

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-1');
  });

  it('sendSubscriptionToServer works with no stored token (cookie authenticates)', async () => {
    const fetchSpy = mockFetchOk({});
    const subscription = { toJSON: () => ({ endpoint: 'https://example.com/push' }) } as unknown as PushSubscription;

    await pushNotificationService.sendSubscriptionToServer(subscription);

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe('include');
    expect(JSON.stringify(init.headers)).not.toContain('Bearer');
  });
});
