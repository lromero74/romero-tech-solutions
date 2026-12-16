// Client subscription upgrades via Stripe hosted Checkout.
// The backend computes the graduated monthly cost and returns a checkout
// URL; the browser leaves for Stripe and returns to /clogin afterwards.
import { isStripeCheckoutUrl } from '../utils/payLink';
import { apiService } from './apiService';

export type SubscriptionTier = 'subscribed' | 'enterprise';

interface StartUpgradeArgs {
  apiBaseUrl: string;
  targetTier: SubscriptionTier;
  additionalDevices?: number;
  /** Injectable for tests (jsdom location is non-configurable). */
  redirect?: (url: string) => void;
}

export async function startSubscriptionUpgrade({
  apiBaseUrl,
  targetTier,
  additionalDevices,
  redirect = (url: string) => window.location.assign(url),
}: StartUpgradeArgs): Promise<{ checkoutUrl: string; sessionId: string }> {
  const body: { target_tier: SubscriptionTier; additional_devices?: number } = {
    target_tier: targetTier,
  };
  if (additionalDevices !== undefined) {
    body.additional_devices = additionalDevices;
  }
  // Authenticates via the HttpOnly session cookie (bug-sweep H1), with the
  // CSRF token the backend enforces on cookie-authed mutations (pass-2 High).
  const csrfToken = await apiService.getToken();
  const response = await fetch(`${apiBaseUrl}/subscription/upgrade`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
    },
    credentials: 'include',
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || !data.success || !data.checkout_url) {
    throw new Error(data.message || 'Failed to start subscription checkout');
  }
  // The URL leaves our origin: allowlist it exactly like InvoicePay does so
  // a compromised or buggy backend response cannot navigate the user off-site.
  if (!isStripeCheckoutUrl(data.checkout_url)) {
    throw new Error('Refusing to open a non-Stripe checkout URL');
  }
  redirect(data.checkout_url);
  return { checkoutUrl: data.checkout_url, sessionId: data.session_id };
}
