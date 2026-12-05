/**
 * Pricing page: the new-client banner + policy line are driven by the live
 * policies.firstEngagementOffer (not by the legacy newClientFirstHourFree flag).
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { enTranslations } from '../../translations/en';

jest.mock('../../services/apiService', () => ({
  __esModule: true,
  default: { get: jest.fn() },
}));
jest.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    t: (key: string) => (enTranslations as Record<string, string>)[key] ?? key,
  }),
}));
jest.mock('../../components/common/ParticleBackground', () => ({ __esModule: true, default: () => null }));
jest.mock('../../components/seo/StructuredData', () => ({ __esModule: true, default: () => null }));

import Pricing, { getActiveFirstHourPrice, formatOfferPrice } from '../../pages/Pricing';
import apiService from '../../services/apiService';

const mockedGet = apiService.get as jest.Mock;

const respond = (policies: Record<string, unknown>) =>
  mockedGet.mockResolvedValue({
    success: true,
    data: {
      categories: [{ id: '1', name: 'Standard', baseRate: 75, description: '', isDefault: true, displayOrder: 1 }],
      tiers: [],
      schedule: [],
      policies: { minimumHours: 1, roundingMinutes: 15, ...policies },
    },
  });

const renderPage = async () => {
  render(<Pricing setCurrentPage={() => {}} />);
  await screen.findByText(enTranslations['pricing.managed.title']);
};

describe('Pricing first-engagement offer copy', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows the paid price in banner and policy line (price 50)', async () => {
    respond({ firstEngagementOffer: { enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true }, newClientFirstHourFree: false });
    await renderPage();
    expect(screen.getByText('Your First Hour Is Just $50 for New Clients!')).toBeInTheDocument();
    expect(screen.getByText(/the first hour of your first engagement is \$50;/)).toBeInTheDocument();
    expect(screen.queryByText(/risk-free/i)).toBeNull();
    expect(screen.queryByText(/first hour.*free/i)).toBeNull();
  });

  it('shows cents only when needed', async () => {
    respond({ firstEngagementOffer: { enabled: true, firstHourPrice: 49.5, laterHoursAtBaseRate: true } });
    await renderPage();
    expect(screen.getByText('Your First Hour Is Just $49.50 for New Clients!')).toBeInTheDocument();
  });

  it('says free when the price is 0', async () => {
    respond({ firstEngagementOffer: { enabled: true, firstHourPrice: 0, laterHoursAtBaseRate: true }, newClientFirstHourFree: true });
    await renderPage();
    expect(screen.getByText('Your First Hour Is Free for New Clients!')).toBeInTheDocument();
    expect(screen.getByText(/first hour of your first engagement is free;/)).toBeInTheDocument();
  });

  it('hides banner and policy line when the offer is disabled', async () => {
    respond({ firstEngagementOffer: { enabled: false, firstHourPrice: 50, laterHoursAtBaseRate: true }, newClientFirstHourFree: false });
    await renderPage();
    expect(screen.queryByText(/Your First Hour/)).toBeNull();
    expect(screen.queryByText(enTranslations['pricing.policies.newClient.title'] + ':')).toBeNull();
  });

  it('falls back to the legacy flag (free) when firstEngagementOffer is absent', async () => {
    respond({ newClientFirstHourFree: true });
    await renderPage();
    expect(screen.getByText('Your First Hour Is Free for New Clients!')).toBeInTheDocument();
  });

  it('helpers: null when nothing is on offer, formatting', () => {
    expect(getActiveFirstHourPrice(undefined)).toBeNull();
    expect(getActiveFirstHourPrice({ minimumHours: 1, roundingMinutes: 15 } as never)).toBeNull();
    expect(formatOfferPrice(50)).toBe('$50');
    expect(formatOfferPrice(49.5)).toBe('$49.50');
  });
});
