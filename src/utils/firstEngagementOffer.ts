/**
 * Shared helpers for the admin-configured "first engagement" offer
 * (policies.firstEngagementOffer from GET /api/public/pricing).
 * Single source for the Pricing page, the login page and the schedulers.
 */

export interface FirstEngagementOffer {
  enabled: boolean;
  firstHourPrice: number;
  laterHoursAtBaseRate: boolean;
}

export interface FirstEngagementPolicies {
  newClientFirstHourFree?: boolean;
  firstEngagementOffer?: FirstEngagementOffer;
}

/**
 * The live first-engagement offer: price to show, or null when no offer is
 * running. Falls back to the legacy newClientFirstHourFree flag (= free) when
 * the server does not send firstEngagementOffer.
 */
export const getActiveFirstHourPrice = (policies?: FirstEngagementPolicies | null): number | null => {
  if (!policies) return null;
  const offer = policies.firstEngagementOffer;
  if (offer) {
    return offer.enabled && Number.isFinite(offer.firstHourPrice) ? offer.firstHourPrice : null;
  }
  return policies.newClientFirstHourFree ? 0 : null;
};

// Cents only when needed: $50, $49.50
export const formatOfferPrice = (price: number): string =>
  Number.isInteger(price) ? `$${price}` : `$${price.toFixed(2)}`;

/**
 * Sign-up call-to-action text. `price` null (offer off / unknown) yields the
 * neutral text that makes no price or "free" claim.
 */
export const getSignUpLabel = (t: (key: any) => string, price: number | null): string => {
  if (price === null) return t('login.noAccount');
  if (price === 0) return t('login.noAccount.free');
  return t('login.noAccount.price').replace('{price}', formatOfferPrice(price));
};
