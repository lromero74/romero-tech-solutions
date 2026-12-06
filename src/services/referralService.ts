import { apiService } from './apiService';

// Client + admin API wrapper for the referral program. All calls go through apiService.

export const REFERRAL_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
export const REASON_MIN = 3;
export const REASON_MAX = 500;

/** Uppercase + trim; returns '' when the input is not a string. */
export const cleanReferralCode = (input: unknown): string =>
  typeof input === 'string' ? input.trim().toUpperCase() : '';

export const isValidReferralCode = (input: unknown): boolean =>
  REFERRAL_CODE_RE.test(cleanReferralCode(input));

/** Free-text reason: trimmed length must be REASON_MIN..REASON_MAX. */
export const isValidReason = (input: string): boolean => {
  const n = input.trim().length;
  return n >= REASON_MIN && n <= REASON_MAX;
};

export interface ReferralReward { status: string; eligibleAt: string | null; expiresAt: string | null }
export interface ReferredPerson { initial: string; status: string }
export interface ReferralSummary {
  /** false when the program is switched off: the UI hides the feature entirely. */
  enabled?: boolean;
  code: string;
  stats: { signedUp: number; paid: number; rewardsAvailable: number; rewardsUsed: number };
  rewards: ReferralReward[];
  referred: ReferredPerson[];
}

export interface AdminReferral {
  id: number | string;
  referrerName: string;
  referredName: string;
  status: string;
  reviewFlags: string[];
  qualifiedVia: string | null;
  rewardId: number | string | null;
  rewardStatus: string | null;
  createdAt: string | null;
  qualifiedAt: string | null;
}

export interface ReferralSettings {
  enabled: boolean;
  holdDays: number;
  rewardExpiryDays: number;
  maxAvailableRewardsPerReferrer: number;
  maxLifetimeRewardsPerReferrer: number | null;
}

interface Envelope<T> { success: boolean; data?: T; message?: string; error?: string }

const unwrap = <T>(res: Envelope<T>, fallbackMsg: string): T => {
  if (!res || !res.success || res.data === undefined) {
    throw new Error(res?.message || res?.error || fallbackMsg);
  }
  return res.data;
};

const ensureOk = (res: Envelope<unknown>, fallbackMsg: string): void => {
  if (!res || !res.success) throw new Error(res?.message || res?.error || fallbackMsg);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>;
const pick = (o: Raw, camel: string, snake: string) => (o[camel] !== undefined ? o[camel] : o[snake]);

/** Accepts camelCase (the documented contract) or raw snake_case rows (listReferralsForAdmin). */
export const normalizeAdminReferral = (o: Raw): AdminReferral => {
  const flags = pick(o, 'reviewFlags', 'review_flags');
  return {
    id: o.id,
    referrerName: String(pick(o, 'referrerName', 'referrer_name') ?? ''),
    referredName: String(pick(o, 'referredName', 'referred_name') ?? ''),
    status: String(o.status ?? ''),
    reviewFlags: Array.isArray(flags) ? flags.map(String) : [],
    qualifiedVia: pick(o, 'qualifiedVia', 'qualified_via') ?? null,
    rewardId: pick(o, 'rewardId', 'reward_id') ?? null,
    rewardStatus: pick(o, 'rewardStatus', 'reward_status') ?? null,
    createdAt: pick(o, 'createdAt', 'created_at') ?? null,
    qualifiedAt: pick(o, 'qualifiedAt', 'qualified_at') ?? null
  };
};

export const referralService = {
  async getMyReferrals(): Promise<ReferralSummary> {
    const res = await apiService.get<Envelope<ReferralSummary>>('/client/referrals/me');
    return unwrap(res, 'Failed to load referrals');
  },

  /** Hint only; callers must never block signup on this. Resolves false on any failure. */
  async validateCode(code: string): Promise<boolean> {
    const clean = cleanReferralCode(code);
    if (!REFERRAL_CODE_RE.test(clean)) return false;
    try {
      const res = await apiService.post<Envelope<{ valid: boolean }>>('/public/referrals/validate', { code: clean });
      return !!(res && res.success && res.data && res.data.valid);
    } catch {
      return false;
    }
  },

  async listAdmin(params: { status?: string; limit?: number; offset?: number } = {}): Promise<AdminReferral[]> {
    const q = new URLSearchParams();
    if (params.status) q.set('status', params.status);
    if (params.limit !== undefined) q.set('limit', String(params.limit));
    if (params.offset !== undefined) q.set('offset', String(params.offset));
    const qs = q.toString();
    const res = await apiService.get<Envelope<Raw[] | { referrals: Raw[] }>>(`/admin/referrals${qs ? `?${qs}` : ''}`);
    // The backend returns the rows as `data: [...]`; also accept `data: {referrals: [...]}`.
    const body = unwrap(res, 'Failed to load referrals');
    const rows = Array.isArray(body) ? body : (body && Array.isArray((body as { referrals?: Raw[] }).referrals) ? (body as { referrals: Raw[] }).referrals : []);
    return rows.map(normalizeAdminReferral);
  },

  async approve(id: number | string): Promise<void> {
    ensureOk(await apiService.post<Envelope<unknown>>(`/admin/referrals/${encodeURIComponent(String(id))}/approve`, {}), 'Approve failed');
  },

  async reject(id: number | string, reason: string): Promise<void> {
    ensureOk(await apiService.post<Envelope<unknown>>(`/admin/referrals/${encodeURIComponent(String(id))}/reject`, { reason: reason.trim() }), 'Reject failed');
  },

  async voidReward(rewardId: number | string, reason: string): Promise<void> {
    ensureOk(await apiService.post<Envelope<unknown>>(`/admin/referrals/rewards/${encodeURIComponent(String(rewardId))}/void`, { reason: reason.trim() }), 'Void failed');
  },

  async getSettings(): Promise<ReferralSettings> {
    return unwrap(await apiService.get<Envelope<ReferralSettings>>('/admin/referrals/settings'), 'Failed to load settings');
  },

  async saveSettings(s: ReferralSettings): Promise<ReferralSettings> {
    const res = await apiService.put<Envelope<ReferralSettings>>('/admin/referrals/settings', s);
    ensureOk(res, 'Failed to save settings');
    return res.data ?? s;
  }
};

export default referralService;
