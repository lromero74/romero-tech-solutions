/**
 * Login sign-up CTA: driven by the live offer (GET /api/public/pricing), with a
 * neutral fallback that makes no price/free claim.
 */
import { renderHook, waitFor } from '@testing-library/react';
import { enTranslations } from '../../translations/en';
import { esTranslations } from '../../translations/es';

jest.mock('../../services/apiService', () => ({
  __esModule: true,
  default: { get: jest.fn() },
}));

import apiService from '../../services/apiService';
import { useFirstEngagementOfferPrice } from '../../hooks/useFirstEngagementOfferPrice';
import { getSignUpLabel, getActiveFirstHourPrice, formatOfferPrice } from '../../utils/firstEngagementOffer';

const mockedGet = apiService.get as jest.Mock;
const tEn = (key: string) => (enTranslations as Record<string, string>)[key] ?? key;
const tEs = (key: string) => (esTranslations as Record<string, string>)[key] ?? key;
const offer = (o: Record<string, unknown>) => ({ success: true, data: { policies: { firstEngagementOffer: o } } });

describe('getSignUpLabel', () => {
  it('shows the live price without hard-coding it', () => {
    expect(getSignUpLabel(tEn, 50)).toBe('Sign up - your first hour is just $50');
    expect(getSignUpLabel(tEn, 49.5)).toBe('Sign up - your first hour is just $49.50');
    expect(getSignUpLabel(tEs, 75)).toContain('$75');
  });
  it('says free only for price 0', () => {
    expect(getSignUpLabel(tEn, 0)).toMatch(/free/i);
  });
  it('falls back to neutral text with no price or free claim', () => {
    const label = getSignUpLabel(tEn, null);
    expect(label).toBe('Sign up to get started');
    expect(label).not.toMatch(/\$|free|hour/i);
    expect(getSignUpLabel(tEs, null)).not.toMatch(/\$|gratis|hora/i);
  });
});

describe('getActiveFirstHourPrice / formatOfferPrice (shared util)', () => {
  it('null when disabled or missing; legacy free flag => 0', () => {
    expect(getActiveFirstHourPrice(undefined)).toBeNull();
    expect(getActiveFirstHourPrice({ firstEngagementOffer: { enabled: false, firstHourPrice: 50, laterHoursAtBaseRate: true } })).toBeNull();
    expect(getActiveFirstHourPrice({ newClientFirstHourFree: true })).toBe(0);
    expect(formatOfferPrice(50)).toBe('$50');
  });
});

describe('useFirstEngagementOfferPrice', () => {
  beforeEach(() => jest.clearAllMocks());

  it('returns the live price from /public/pricing', async () => {
    mockedGet.mockResolvedValue(offer({ enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true }));
    const { result } = renderHook(() => useFirstEngagementOfferPrice());
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toBe(50));
    expect(mockedGet).toHaveBeenCalledWith('/public/pricing');
  });

  it('stays null when the offer is disabled', async () => {
    mockedGet.mockResolvedValue(offer({ enabled: false, firstHourPrice: 50, laterHoursAtBaseRate: true }));
    const { result } = renderHook(() => useFirstEngagementOfferPrice());
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });

  it('stays null when the fetch fails', async () => {
    mockedGet.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useFirstEngagementOfferPrice());
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });
});
