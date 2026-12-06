import React, { useCallback, useEffect, useState } from 'react';
import { Gift, RefreshCw } from 'lucide-react';
import { usePermission } from '../../hooks/usePermission';
import GenericModal from '../shared/GenericModal';
import {
  referralService,
  AdminReferral,
  ReferralSettings,
  REASON_MIN,
  REASON_MAX,
  isValidReason
} from '../../services/referralService';

const STATUSES = ['', 'pending', 'paid_pending_hold', 'qualified', 'needs_review', 'rejected', 'reversed'];
const label = (s: string) => (s ? s.replace(/_/g, ' ') : 'All');

const CHIP: Record<string, string> = {
  qualified: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  needs_review: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  paid_pending_hold: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  reversed: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
};
const CHIP_DEFAULT = 'bg-gray-200 text-gray-800 dark:bg-gray-600 dark:text-gray-100';

const INPUT = 'w-full px-3 py-2 border rounded-md bg-white dark:bg-gray-700 border-gray-300 dark:border-gray-600 text-gray-900 dark:text-gray-100';
const BTN = 'min-h-[44px] px-4 rounded-md text-sm font-medium';
const BTN_PRIMARY = `${BTN} bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50`;
const BTN_DANGER = `${BTN} bg-red-600 hover:bg-red-700 text-white disabled:opacity-50`;
const BTN_SECONDARY = `${BTN} bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-100`;

type Action =
  | { kind: 'approve'; row: AdminReferral }
  | { kind: 'reject'; row: AdminReferral }
  | { kind: 'void'; row: AdminReferral };

const fmtDate = (iso: string | null) => {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString();
};

const Chip: React.FC<{ status: string }> = ({ status }) => (
  <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${CHIP[status] || CHIP_DEFAULT}`}>{label(status)}</span>
);

const AdminReferrals: React.FC = () => {
  const { checkPermission } = usePermission();
  const canView = checkPermission('view.referrals.enable');
  const canManage = checkPermission('manage.referrals.enable');

  const [rows, setRows] = useState<AdminReferral[]>([]);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [settings, setSettings] = useState<ReferralSettings | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await referralService.listAdmin({ status: status || undefined, limit: 100, offset: 0 }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load referrals');
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => { if (canView) load(); }, [canView, load]);

  useEffect(() => {
    if (!canManage) return;
    referralService.getSettings().then(setSettings).catch((e) => {
      setSettingsError(e instanceof Error ? e.message : 'Failed to load settings');
    });
  }, [canManage]);

  const openAction = (a: Action) => { setAction(a); setReason(''); setActionError(null); };
  const closeAction = () => { if (!acting) setAction(null); };

  const needsReason = action?.kind === 'reject' || action?.kind === 'void';
  const reasonOk = !needsReason || isValidReason(reason);

  const runAction = async () => {
    if (!action || !reasonOk) return;
    setActing(true);
    setActionError(null);
    try {
      if (action.kind === 'approve') await referralService.approve(action.row.id);
      else if (action.kind === 'reject') await referralService.reject(action.row.id, reason);
      else if (action.row.rewardId !== null) await referralService.voidReward(action.row.rewardId, reason);
      setAction(null);
      setNotice('Done.');
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Action failed');
    } finally {
      setActing(false);
    }
  };

  const setNum = (key: 'holdDays' | 'rewardExpiryDays' | 'maxAvailableRewardsPerReferrer', v: string) =>
    setSettings((s) => (s ? { ...s, [key]: v === '' ? NaN : Number(v) } : s));

  const settingsValid = (s: ReferralSettings): boolean => {
    const int = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
    return int(s.holdDays, 0, 90) && int(s.rewardExpiryDays, 1, 1825) && int(s.maxAvailableRewardsPerReferrer, 1, 100) &&
      (s.maxLifetimeRewardsPerReferrer === null || int(s.maxLifetimeRewardsPerReferrer, 1, 10000));
  };

  const saveSettings = async () => {
    if (!settings || !settingsValid(settings)) return;
    setSavingSettings(true);
    setSettingsError(null);
    try {
      setSettings(await referralService.saveSettings(settings));
      setNotice('Settings saved.');
    } catch (e) {
      setSettingsError(e instanceof Error ? e.message : 'Failed to save settings');
    } finally {
      setSavingSettings(false);
    }
  };

  if (!canView) {
    return <div role="alert" className="p-6 text-gray-700 dark:text-gray-300">You do not have permission to view referrals.</div>;
  }

  const rowActions = (r: AdminReferral) => {
    if (!canManage) return null;
    const canVoid = r.rewardId !== null && ['pending', 'available'].includes(r.rewardStatus || '');
    const canDecide = r.status === 'needs_review';
    if (!canVoid && !canDecide) return null;
    return (
      <div className="flex flex-wrap gap-2">
        {canDecide && <button type="button" className={BTN_PRIMARY} onClick={() => openAction({ kind: 'approve', row: r })}>Approve</button>}
        {canDecide && <button type="button" className={BTN_DANGER} onClick={() => openAction({ kind: 'reject', row: r })}>Reject</button>}
        {canVoid && <button type="button" className={BTN_DANGER} onClick={() => openAction({ kind: 'void', row: r })}>Void reward</button>}
      </div>
    );
  };

  const flags = (r: AdminReferral) =>
    r.reviewFlags.length > 0 && (
      <ul className="flex flex-wrap gap-1 mt-1">
        {r.reviewFlags.map((f) => (
          <li key={f} className="text-xs px-2 py-0.5 rounded bg-yellow-100 text-yellow-900 dark:bg-yellow-900/40 dark:text-yellow-200">{f.replace(/_/g, ' ')}</li>
        ))}
      </ul>
    );

  const rowTint = (r: AdminReferral) => (r.status === 'needs_review' ? 'bg-yellow-50 dark:bg-yellow-900/20' : '');

  return (
    <div className="p-4 sm:p-6 space-y-6 text-gray-900 dark:text-gray-100">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold flex items-center"><Gift className="h-5 w-5 mr-2" aria-hidden="true" />Referrals</h2>
        <div className="flex items-center gap-2">
          <label htmlFor="referral-status" className="text-sm">Status</label>
          <select id="referral-status" value={status} onChange={(e) => setStatus(e.target.value)} className={`${INPUT} w-auto min-h-[44px]`}>
            {STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </select>
          <button type="button" onClick={load} className={BTN_SECONDARY} aria-label="Refresh"><RefreshCw className="h-4 w-4" /></button>
        </div>
      </div>

      {notice && <div role="status" className="p-3 rounded-md bg-green-50 text-green-800 dark:bg-green-900/30 dark:text-green-200 text-sm">{notice}</div>}
      {error && <div role="alert" className="p-3 rounded-md bg-red-50 text-red-800 dark:bg-red-900/30 dark:text-red-200 text-sm">{error}</div>}
      {loading && <p role="status" className="text-sm">Loading...</p>}
      {!loading && !error && rows.length === 0 && <p className="text-sm text-gray-600 dark:text-gray-300">No referrals found.</p>}

      {rows.length > 0 && (
        <>
          {/* Mobile cards */}
          <ul className="space-y-3 md:hidden" data-testid="referral-cards">
            {rows.map((r) => (
              <li key={r.id} className={`rounded-lg border border-gray-200 dark:border-gray-700 p-3 space-y-2 ${rowTint(r)}`}>
                <div className="flex items-center justify-between gap-2"><Chip status={r.status} /><span className="text-xs">{fmtDate(r.createdAt)}</span></div>
                <div className="text-sm"><span className="font-medium">Referrer:</span> {r.referrerName}</div>
                <div className="text-sm"><span className="font-medium">Referred:</span> {r.referredName}</div>
                <div className="text-sm"><span className="font-medium">Reward:</span> {r.rewardStatus ? label(r.rewardStatus) : '-'}</div>
                {flags(r)}
                {rowActions(r)}
              </li>
            ))}
          </ul>

          {/* Desktop table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="min-w-full text-sm" data-testid="referral-table">
              <thead>
                <tr className="text-left border-b border-gray-200 dark:border-gray-700">
                  <th className="py-2 pr-3">Referrer</th><th className="py-2 pr-3">Referred</th><th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Qualified via</th><th className="py-2 pr-3">Reward</th><th className="py-2 pr-3">Created</th><th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={`border-b border-gray-100 dark:border-gray-800 align-top ${rowTint(r)}`}>
                    <td className="py-2 pr-3">{r.referrerName}</td>
                    <td className="py-2 pr-3">{r.referredName}</td>
                    <td className="py-2 pr-3"><Chip status={r.status} />{flags(r)}</td>
                    <td className="py-2 pr-3">{r.qualifiedVia ? label(r.qualifiedVia) : '-'}</td>
                    <td className="py-2 pr-3">{r.rewardStatus ? label(r.rewardStatus) : '-'}</td>
                    <td className="py-2 pr-3">{fmtDate(r.createdAt)}</td>
                    <td className="py-2">{rowActions(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {canManage && (
        <section className="rounded-lg border border-gray-200 dark:border-gray-700 p-4 space-y-3" aria-label="Referral settings">
          <h3 className="text-lg font-semibold">Program settings</h3>
          {settingsError && <div role="alert" className="text-sm text-red-700 dark:text-red-300">{settingsError}</div>}
          {settings && (
            <div className="space-y-3 max-w-md">
              <label className="flex items-center gap-2 min-h-[44px]">
                <input type="checkbox" checked={settings.enabled} onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })} className="h-5 w-5" />
                <span>Program enabled</span>
              </label>
              <label className="block text-sm">Hold days (0-90)
                <input type="number" inputMode="numeric" min={0} max={90} value={Number.isNaN(settings.holdDays) ? '' : settings.holdDays} onChange={(e) => setNum('holdDays', e.target.value)} className={INPUT} />
              </label>
              <label className="block text-sm">Reward expiry days (1-1825)
                <input type="number" inputMode="numeric" min={1} max={1825} value={Number.isNaN(settings.rewardExpiryDays) ? '' : settings.rewardExpiryDays} onChange={(e) => setNum('rewardExpiryDays', e.target.value)} className={INPUT} />
              </label>
              <label className="block text-sm">Max available rewards per referrer (1-100)
                <input type="number" inputMode="numeric" min={1} max={100} value={Number.isNaN(settings.maxAvailableRewardsPerReferrer) ? '' : settings.maxAvailableRewardsPerReferrer} onChange={(e) => setNum('maxAvailableRewardsPerReferrer', e.target.value)} className={INPUT} />
              </label>
              <label className="block text-sm">Max lifetime rewards per referrer (blank = unlimited)
                <input
                  type="number" inputMode="numeric" min={1} max={10000}
                  value={settings.maxLifetimeRewardsPerReferrer === null || Number.isNaN(settings.maxLifetimeRewardsPerReferrer) ? '' : settings.maxLifetimeRewardsPerReferrer}
                  onChange={(e) => setSettings({ ...settings, maxLifetimeRewardsPerReferrer: e.target.value === '' ? null : Number(e.target.value) })}
                  className={INPUT}
                />
              </label>
              {!settingsValid(settings) && <p className="text-xs text-red-700 dark:text-red-300">One or more values are out of range.</p>}
              <button type="button" className={BTN_PRIMARY} disabled={savingSettings || !settingsValid(settings)} onClick={saveSettings}>
                {savingSettings ? 'Saving...' : 'Save settings'}
              </button>
            </div>
          )}
        </section>
      )}

      <GenericModal
        isOpen={action !== null}
        onClose={closeAction}
        maxWidth="md"
        title={action?.kind === 'approve' ? 'Approve referral' : action?.kind === 'reject' ? 'Reject referral' : 'Void reward'}
      >
        {action && (
          <div className="p-4 sm:p-6 space-y-4 text-gray-900 dark:text-gray-100">
            <p className="text-sm">
              {action.kind === 'approve' && 'Approve this referral and grant the reward?'}
              {action.kind === 'reject' && 'Reject this referral? The referrer will not receive a reward.'}
              {action.kind === 'void' && 'Void this reward? This cannot be undone.'}
              {' '}({action.row.referrerName} / {action.row.referredName})
            </p>
            {needsReason && (
              <div>
                <label htmlFor="referral-reason" className="block text-sm font-medium mb-1">Reason ({REASON_MIN}-{REASON_MAX} characters)</label>
                <textarea
                  id="referral-reason" rows={3} maxLength={REASON_MAX} value={reason}
                  onChange={(e) => setReason(e.target.value)} className={INPUT}
                />
                <div className="text-xs mt-1">{reason.trim().length}/{REASON_MAX}</div>
              </div>
            )}
            {actionError && <div role="alert" className="text-sm text-red-700 dark:text-red-300">{actionError}</div>}
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button type="button" className={BTN_SECONDARY} onClick={closeAction} disabled={acting}>Cancel</button>
              <button type="button" className={action.kind === 'approve' ? BTN_PRIMARY : BTN_DANGER} onClick={runAction} disabled={acting || !reasonOk}>
                {acting ? 'Working...' : action.kind === 'approve' ? 'Approve' : action.kind === 'reject' ? 'Reject' : 'Void'}
              </button>
            </div>
          </div>
        )}
      </GenericModal>
    </div>
  );
};

export default AdminReferrals;
