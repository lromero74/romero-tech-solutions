import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn() },
  default: {},
}));
jest.mock('../../../contexts/ClientLanguageContext', () => ({
  useClientLanguage: () => ({
    language: 'en',
    t: (_k: string, a?: unknown, b?: string) => (typeof a === 'string' ? a : b ?? _k),
  }),
}));
jest.mock('../../../contexts/ClientThemeContext', () => ({
  useClientTheme: () => ({ isDarkMode: false }),
}));

import { apiService } from '../../../services/apiService';
import ReferralCard from '../../../components/client/ReferralCard';
import EngagementEstimateSummary from '../../../components/client/EngagementEstimateSummary';

const get = apiService.get as jest.Mock;

const DATA = {
  success: true,
  data: {
    code: 'K7M2QX9P',
    stats: { signedUp: 3, paid: 1, rewardsAvailable: 1, rewardsUsed: 0 },
    rewards: [{ status: 'available', eligibleAt: '2026-12-01T00:00:00Z', expiresAt: '2027-12-01T00:00:00Z' }],
    referred: [{ initial: 'J', status: 'qualified' }, { initial: '<b>', status: 'pending' }],
  },
};

describe('ReferralCard', () => {
  beforeEach(() => get.mockReset());

  it('loads through apiService and shows code, stats, reward and initials only', async () => {
    get.mockResolvedValue(DATA);
    render(<ReferralCard />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    const code = await screen.findByTestId('referral-code');
    expect(code).toHaveTextContent('K7M2QX9P');
    expect(code.className).toContain('break-all');
    expect(code.className).toContain('font-mono');
    expect(get).toHaveBeenCalledWith('/client/referrals/me');
    expect(screen.getByTestId('referral-stats')).toHaveTextContent('3');
    expect(screen.getByText('Available', { selector: 'span' })).toBeInTheDocument();
    // a hostile initial is rendered as one text character, never HTML
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(/Earn one hour/)).toBeInTheDocument();
  });

  it('copies the code and the share link, using the clogin ?ref= path', async () => {
    get.mockResolvedValue(DATA);
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<ReferralCard />);
    await screen.findByTestId('referral-code');
    fireEvent.click(screen.getByText('Copy code'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('K7M2QX9P'));
    fireEvent.click(screen.getByText('Copy share link'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/clogin?ref=K7M2QX9P`));
  });

  it('shows an error state with retry when the load fails', async () => {
    get.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(DATA);
    render(<ReferralCard />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
    fireEvent.click(screen.getByText('Try Again'));
    expect(await screen.findByTestId('referral-code')).toBeInTheDocument();
  });

  it('tap targets are at least 44px', async () => {
    get.mockResolvedValue(DATA);
    render(<ReferralCard />);
    await screen.findByTestId('referral-code');
    expect(screen.getByText('Copy code').closest('button')!.className).toContain('min-h-[44px]');
  });
});

describe('EngagementEstimateSummary referral line', () => {
  const t = (_k: string, _p?: unknown, f?: string) => f || _k;
  const est = { total: 75, billableHours: 1, breakdown: [{ tierName: 'Standard', multiplier: 1, hours: 1, cost: 75 }] };

  it('shows the line only when referralRewardApplied is true', () => {
    const { rerender } = render(<EngagementEstimateSummary estimate={{ ...est, referralRewardApplied: true } as never} t={t} />);
    expect(screen.getByText('Referral reward applied to your next invoice')).toBeInTheDocument();
    rerender(<EngagementEstimateSummary estimate={est as never} t={t} />);
    expect(screen.queryByTestId('estimate-referral-reward')).toBeNull();
  });
});
