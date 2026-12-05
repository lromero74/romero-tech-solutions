import { useEffect, useState } from 'react';
import apiService from '../services/apiService';
import { getActiveFirstHourPrice, FirstEngagementPolicies } from '../utils/firstEngagementOffer';

/**
 * Live first-hour price from GET /api/public/pricing (policies.firstEngagementOffer).
 * Returns null while loading, when the offer is disabled, or if the fetch fails,
 * so callers can fall back to wording that makes no price/free claim.
 */
export function useFirstEngagementOfferPrice(): number | null {
  const [price, setPrice] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await apiService.get<{ success?: boolean; data?: { policies?: FirstEngagementPolicies } }>(
          '/public/pricing'
        );
        if (!cancelled && response?.success) {
          setPrice(getActiveFirstHourPrice(response.data?.policies));
        }
      } catch {
        // Offer unknown: keep the neutral fallback text.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return price;
}
