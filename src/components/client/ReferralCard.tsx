import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Check, Share2, Gift } from 'lucide-react';
import { useClientTheme } from '../../contexts/ClientThemeContext';
import { useClientLanguage } from '../../contexts/ClientLanguageContext';
import { referralService, ReferralSummary } from '../../services/referralService';
import { formatLongDate } from '../../utils/dateFormatter';

const TERMS_FALLBACK =
  'Earn one hour at our discounted first-hour rate each time someone you refer signs up and pays for their first service. Rewards become available 14 days after their payment, expire after 12 months, have no cash value, and may be voided if abuse or a refund is detected.';

const REWARD_STATUSES = ['pending', 'available', 'consumed', 'void', 'expired'];
const REFERRED_STATUSES = ['pending', 'paid_pending_hold', 'qualified', 'needs_review', 'rejected', 'reversed'];

const CHIP: Record<string, string> = {
  available: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  qualified: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  consumed: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  pending: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  paid_pending_hold: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  needs_review: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300'
};
const CHIP_DEFAULT = 'bg-gray-200 text-gray-800 dark:bg-gray-600 dark:text-gray-100';

const ReferralCard: React.FC = () => {
  const { isDarkMode } = useClientTheme();
  const { t, language } = useClientLanguage();
  const [data, setData] = useState<ReferralSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setData(await referralService.getMyReferrals());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const text = isDarkMode ? 'text-white' : 'text-gray-900';
  const textSecondary = isDarkMode ? 'text-gray-300' : 'text-gray-600';
  const panel = isDarkMode ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200';
  const inner = isDarkMode ? 'bg-gray-700 border-gray-600' : 'bg-gray-50 border-gray-200';
  const btn = `min-h-[44px] px-4 inline-flex items-center justify-center rounded-md border text-sm font-medium ${
    isDarkMode ? 'bg-gray-700 border-gray-600 text-white hover:bg-gray-600' : 'bg-white border-gray-300 text-gray-800 hover:bg-gray-50'
  }`;

  const code = data?.code ?? '';
  const shareLink = `${window.location.origin}/clogin?ref=${encodeURIComponent(code)}`;

  const copyText = async (value: string, which: 'code' | 'link') => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      // Fallback for insecure contexts / older browsers
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      document.body.removeChild(ta);
    }
    if (ok) {
      setCopied(which);
      setTimeout(() => setCopied(null), 2000);
    }
  };

  const fmt = (iso: string | null) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : formatLongDate(d, t, language);
  };

  const statusLabel = (status: string, group: 'rewards' | 'referred') => {
    const known = (group === 'rewards' ? REWARD_STATUSES : REFERRED_STATUSES).includes(status);
    const plain = status.replace(/_/g, ' ');
    const readable = plain.charAt(0).toUpperCase() + plain.slice(1);
    return known ? t(`client.referrals.${group}.status.${status}`, readable) : readable;
  };

  const chip = (status: string, group: 'rewards' | 'referred') => (
    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${CHIP[status] || CHIP_DEFAULT}`}>
      {statusLabel(status, group)}
    </span>
  );

  return (
    <div className={`rounded-lg border p-4 sm:p-6 space-y-5 ${panel}`} data-testid="referral-card">
      <div>
        <h3 className={`text-lg font-semibold flex items-center ${text}`}>
          <Gift className="h-5 w-5 mr-2 flex-shrink-0" aria-hidden="true" />
          {t('client.referrals.title', 'Refer a friend')}
        </h3>
        <p className={`text-sm mt-1 ${textSecondary}`}>
          {t('client.referrals.subtitle', 'Share your code. When someone you refer pays for their first service, you earn a reward.')}
        </p>
      </div>

      {loading && <p role="status" className={`text-sm ${textSecondary}`}>{t('client.referrals.loading', 'Loading your referral details...')}</p>}

      {error && !loading && (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-red-600 dark:text-red-400">{t('client.referrals.error', 'We could not load your referral details.')}</p>
          <button type="button" onClick={load} className={btn}>{t('general.retry', 'Try Again')}</button>
        </div>
      )}

      {data && !loading && !error && (
        <>
          <div>
            <div className={`text-xs font-medium uppercase mb-1 ${textSecondary}`}>{t('client.referrals.yourCode', 'Your referral code')}</div>
            <div
              data-testid="referral-code"
              className={`font-mono text-xl sm:text-2xl tracking-widest break-all rounded-md border px-3 py-3 text-center ${inner} ${text}`}
            >
              {data.code}
            </div>
            <div className="mt-3 flex flex-col sm:flex-row gap-2">
              <button type="button" onClick={() => copyText(data.code, 'code')} className={btn}>
                {copied === 'code' ? <Check className="h-4 w-4 mr-2" aria-hidden="true" /> : <Copy className="h-4 w-4 mr-2" aria-hidden="true" />}
                {copied === 'code' ? t('client.referrals.copied', 'Copied!') : t('client.referrals.copy', 'Copy code')}
              </button>
              <button type="button" onClick={() => copyText(shareLink, 'link')} className={btn}>
                {copied === 'link' ? <Check className="h-4 w-4 mr-2" aria-hidden="true" /> : <Share2 className="h-4 w-4 mr-2" aria-hidden="true" />}
                {copied === 'link' ? t('client.referrals.copied', 'Copied!') : t('client.referrals.share', 'Copy share link')}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2" data-testid="referral-stats">
            {([
              ['signedUp', 'Signed up', data.stats.signedUp],
              ['paid', 'Paid', data.stats.paid],
              ['rewardsAvailable', 'Rewards available', data.stats.rewardsAvailable],
              ['rewardsUsed', 'Rewards used', data.stats.rewardsUsed]
            ] as const).map(([key, fallback, value]) => (
              <div key={key} className={`rounded-md border p-3 ${inner}`}>
                <div className={`text-xl font-semibold ${text}`}>{value}</div>
                <div className={`text-xs ${textSecondary}`}>{t(`client.referrals.stats.${key}`, fallback)}</div>
              </div>
            ))}
          </div>

          <div>
            <h4 className={`text-sm font-semibold mb-2 ${text}`}>{t('client.referrals.rewards.title', 'Your rewards')}</h4>
            {data.rewards.length === 0 ? (
              <p className={`text-sm ${textSecondary}`}>{t('client.referrals.rewards.empty', 'No rewards yet.')}</p>
            ) : (
              <ul className="space-y-2">
                {data.rewards.map((r, i) => (
                  <li key={i} className={`rounded-md border p-3 flex flex-col gap-1 ${inner}`}>
                    <div>{chip(r.status, 'rewards')}</div>
                    {r.eligibleAt && r.status === 'pending' && (
                      <div className={`text-xs ${textSecondary}`}>{t('client.referrals.rewards.availableOn', 'Available')}: {fmt(r.eligibleAt)}</div>
                    )}
                    {r.expiresAt && (r.status === 'pending' || r.status === 'available') && (
                      <div className={`text-xs ${textSecondary}`}>{t('client.referrals.rewards.expiresOn', 'Expires')}: {fmt(r.expiresAt)}</div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h4 className={`text-sm font-semibold mb-2 ${text}`}>{t('client.referrals.referred.title', 'People you referred')}</h4>
            {data.referred.length === 0 ? (
              <p className={`text-sm ${textSecondary}`}>{t('client.referrals.referred.empty', 'No one has signed up with your code yet.')}</p>
            ) : (
              <ul className="space-y-2">
                {data.referred.map((p, i) => (
                  <li key={i} className={`rounded-md border p-3 flex items-center gap-3 ${inner}`}>
                    <span className={`h-8 w-8 flex-shrink-0 rounded-full flex items-center justify-center text-sm font-semibold ${isDarkMode ? 'bg-gray-600 text-white' : 'bg-gray-200 text-gray-800'}`} aria-hidden="true">
                      {String(p.initial ?? '?').slice(0, 1)}
                    </span>
                    {chip(p.status, 'referred')}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <p className={`text-xs ${textSecondary}`}>{t('client.referrals.terms', TERMS_FALLBACK)}</p>
        </>
      )}
    </div>
  );
};

export default ReferralCard;
