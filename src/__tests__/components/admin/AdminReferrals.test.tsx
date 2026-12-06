import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn(), put: jest.fn() },
  default: {},
}));
let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));

import { apiService } from '../../../services/apiService';
import AdminReferrals from '../../../components/admin/AdminReferrals';
import { cleanReferralCode, isValidReferralCode, isValidReason } from '../../../services/referralService';

const get = apiService.get as jest.Mock;
const post = apiService.post as jest.Mock;

const ROWS = {
  success: true,
  data: {
    referrals: [
      { id: 1, referrerName: 'Ann Ref', referredName: 'Bob New', status: 'needs_review', reviewFlags: ['same_ip'], qualifiedVia: null, rewardStatus: null, createdAt: '2026-12-01T00:00:00Z', qualifiedAt: null },
      // raw snake_case row shape from listReferralsForAdmin
      { id: 2, referrer_name: 'Cy Ref', referred_name: 'Di New', status: 'qualified', review_flags: [], qualified_via: 'invoice', reward_id: 9, reward_status: 'available', created_at: '2026-12-02T00:00:00Z', qualified_at: null },
    ],
  },
};
const SETTINGS = { success: true, data: { enabled: true, holdDays: 14, rewardExpiryDays: 365, maxAvailableRewardsPerReferrer: 3, maxLifetimeRewardsPerReferrer: null } };

const route = () => get.mockImplementation((url: string) =>
  Promise.resolve(url.startsWith('/admin/referrals/settings') ? SETTINGS : ROWS));

describe('AdminReferrals', () => {
  beforeEach(() => { get.mockReset(); post.mockReset(); mockPerms = {}; });

  it('denies without view permission and makes no calls', () => {
    render(<AdminReferrals />);
    expect(screen.getByRole('alert')).toHaveTextContent(/do not have permission/i);
    expect(get).not.toHaveBeenCalled();
  });

  it('view-only: lists rows (both shapes), flags, no actions or settings', async () => {
    mockPerms = { 'view.referrals.enable': true };
    route();
    render(<AdminReferrals />);
    const table = await screen.findByTestId('referral-table');
    expect(within(table).getByText('Ann Ref')).toBeInTheDocument();
    expect(within(table).getByText('Cy Ref')).toBeInTheDocument();
    expect(within(table).getByText('same ip')).toBeInTheDocument();
    expect(screen.queryByText('Approve')).toBeNull();
    expect(screen.queryByText('Program settings')).toBeNull();
    expect(get).not.toHaveBeenCalledWith('/admin/referrals/settings');
  });

  it('renders the REAL backend shape: data is a plain array of snake_case rows', async () => {
    mockPerms = { 'view.referrals.enable': true };
    get.mockImplementation((url: string) => Promise.resolve(url.startsWith('/admin/referrals/settings')
      ? SETTINGS
      : { success: true, data: ROWS.data.referrals, pagination: { limit: 50, offset: 0 } }));
    render(<AdminReferrals />);
    const table = await screen.findByTestId('referral-table');
    expect(within(table).getByText('Ann Ref')).toBeInTheDocument();
    expect(within(table).getByText('Cy Ref')).toBeInTheDocument();
  });

  it('filters by status through the query string', async () => {
    mockPerms = { 'view.referrals.enable': true };
    route();
    render(<AdminReferrals />);
    await screen.findByTestId('referral-table');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'needs_review' } });
    await waitFor(() => expect(get).toHaveBeenCalledWith(expect.stringContaining('status=needs_review')));
  });

  it('manage: reject needs a 3..500 char reason, uses a modal not window.confirm', async () => {
    mockPerms = { 'view.referrals.enable': true, 'manage.referrals.enable': true };
    route();
    post.mockResolvedValue({ success: true });
    const confirmSpy = jest.spyOn(window, 'confirm');
    render(<AdminReferrals />);
    const table = await screen.findByTestId('referral-table');
    fireEvent.click(within(table).getByText('Reject'));
    const dialogBtn = screen.getAllByRole('button', { name: 'Reject' }).pop()!;
    expect(dialogBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'ab' } });
    expect(dialogBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'duplicate household' } });
    expect(dialogBtn).toBeEnabled();
    fireEvent.click(dialogBtn);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/referrals/1/reject', { reason: 'duplicate household' }));
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('manage: voids a reward and saves settings via PUT', async () => {
    mockPerms = { 'view.referrals.enable': true, 'manage.referrals.enable': true };
    route();
    post.mockResolvedValue({ success: true });
    (apiService.put as jest.Mock).mockResolvedValue({ success: true, data: SETTINGS.data });
    render(<AdminReferrals />);
    const table = await screen.findByTestId('referral-table');
    fireEvent.click(within(table).getByText('Void reward'));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'refunded' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Void' }).pop()!);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/referrals/rewards/9/void', { reason: 'refunded' }));
    await screen.findByText('Program settings');
    fireEvent.click(await screen.findByText('Save settings'));
    await waitFor(() => expect(apiService.put).toHaveBeenCalledWith('/admin/referrals/settings', SETTINGS.data));
  });
});

describe('referral input helpers', () => {
  it('normalizes and validates codes', () => {
    expect(cleanReferralCode('  k7m2qx9p ')).toBe('K7M2QX9P');
    expect(isValidReferralCode('k7m2qx9p')).toBe(true);
    expect(isValidReferralCode('K7M2QX9I')).toBe(false); // I excluded
    expect(isValidReferralCode('K7M2QX9')).toBe(false);
    expect(isValidReferralCode('<script>')).toBe(false);
    expect(isValidReferralCode(null)).toBe(false);
  });
  it('validates reasons 3..500', () => {
    expect(isValidReason('ab')).toBe(false);
    expect(isValidReason(' abc ')).toBe(true);
    expect(isValidReason('x'.repeat(501))).toBe(false);
  });
});
