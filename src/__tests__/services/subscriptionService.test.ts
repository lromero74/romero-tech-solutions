// Trial upgrade must POST the computed tier to /subscription/upgrade and
// hand the browser to Stripe's hosted checkout — never an alert box.
import { startSubscriptionUpgrade } from '../../services/subscriptionService';
import { apiService } from '../../services/apiService';

describe('subscriptionService.startSubscriptionUpgrade', () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('POSTs the target tier and redirects to the checkout URL', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, checkout_url: 'https://checkout.stripe.com/pay/cs_1' }),
    } as any);
    jest.spyOn(apiService, 'getToken').mockResolvedValue('csrf-1');
    const redirect = jest.fn();
    await startSubscriptionUpgrade({
      apiBaseUrl: 'http://localhost:3001/api',
      targetTier: 'subscribed',
      redirect,
    });
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:3001/api/subscription/upgrade',
      expect.objectContaining({ method: 'POST' })
    );
    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ target_tier: 'subscribed' });
    // Session authenticates via the HttpOnly cookie, never a Bearer header.
    expect(init.credentials).toBe('include');
    expect(JSON.stringify(init.headers)).not.toContain('Bearer');
    // Cookie sessions attach the CSRF token (backend enforces it).
    expect(init.headers['x-csrf-token']).toBe('csrf-1');
    expect(redirect).toHaveBeenCalledWith('https://checkout.stripe.com/pay/cs_1');
  });

  it('refuses a non-Stripe checkout URL instead of redirecting', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, session_id: 'cs_x', checkout_url: 'https://evil.example/phish' }),
    } as any);
    const redirect = jest.fn();
    await expect(
      startSubscriptionUpgrade({
        apiBaseUrl: 'http://x/api',
        targetTier: 'subscribed',
        redirect,
      })
    ).rejects.toThrow(/stripe/i);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('surfaces upgrade errors instead of redirecting', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ success: false, message: 'Profile incomplete' }),
    } as any);
    const redirect = jest.fn();
    await expect(
      startSubscriptionUpgrade({
        apiBaseUrl: 'http://x/api',
        targetTier: 'subscribed',
        redirect,
      })
    ).rejects.toThrow(/Profile incomplete/);
    expect(redirect).not.toHaveBeenCalled();
  });
});
