// Helpers for the public one-invoice pay link page (/pay/:token). The token is a secret capability:
// never log it, store it, or render it.

const PAY_PATH_RE = /^\/pay\/([A-Za-z0-9_-]{43})\/?$/;

/** Token from a /pay/<token> pathname, or null when the path is not a well-formed pay link. */
export const extractPayToken = (pathname: string): string | null => {
  const m = PAY_PATH_RE.exec(pathname);
  return m ? m[1] : null;
};

/**
 * The ONLY redirect target the pay page may navigate to: https://checkout.stripe.com/... with no
 * credentials and no custom port. Anything else (other hosts, javascript:, data:, http:) is refused.
 */
export const isStripeCheckoutUrl = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === 'checkout.stripe.com' && u.port === '' && u.username === '' && u.password === '';
  } catch {
    return false;
  }
};

/** Single navigation seam (mockable in tests). Callers MUST validate with isStripeCheckoutUrl first. */
export const navigateTo = (url: string): void => {
  window.location.assign(url);
};
