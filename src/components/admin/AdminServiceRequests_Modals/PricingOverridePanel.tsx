import React, { useEffect, useState } from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { usePermission } from '../../../hooks/usePermission';
import { adminService } from '../../../services/adminService';

export const PRICING_OVERRIDE_PERMISSION = 'override.service_request_pricing.enable';
const MAX_AMOUNT = 10000; // mirrors backend MAX_FIRST_HOUR_PRICE
const MIN_REASON = 3;
const MAX_REASON = 500;

export interface StoredPricingOverride {
  firstHourPrice: number | null;
  laterHourRate: number | null;
  reason?: string | null;
  setByName?: string | null;
  setAt?: string | null;
}

/** '' => null (use normal rule); otherwise a 0..10000 amount with <=2 decimals, else an error string. */
export const parseOverrideAmount = (raw: string, label: string): { value: number | null; error?: string } => {
  const t = raw.trim();
  if (t === '') return { value: null };
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { value: null, error: `${label} must be a number with at most 2 decimals` };
  const n = Number(t);
  if (n < 0 || n > MAX_AMOUNT) return { value: null, error: `${label} must be between 0 and ${MAX_AMOUNT}` };
  return { value: n };
};

interface Props {
  requestId: string;
  /** Receives the recomputed time-breakdown payload after load/apply/clear. */
  onBreakdownChange: (data: any) => void;
  /** Called after a successful apply/clear (e.g. so the parent reloads its estimate). */
  onChanged?: () => void;
  /** An invoice already exists: invoices are immutable, so the form is replaced by a note. */
  locked?: boolean;
}

/** Executive-only per-request pricing override, shown on the Complete Request screen. */
const PricingOverridePanel: React.FC<Props> = ({ requestId, onBreakdownChange, onChanged, locked = false }) => {
  const { checkPermission } = usePermission();
  const allowed = checkPermission(PRICING_OVERRIDE_PERMISSION);
  const [firstHour, setFirstHour] = useState('');
  const [laterRate, setLaterRate] = useState('');
  const [reason, setReason] = useState('');
  const [current, setCurrent] = useState<StoredPricingOverride | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sync = (data: any) => {
    const o: StoredPricingOverride | null = data?.pricingOverride ?? null;
    setCurrent(o);
    setFirstHour(o && o.firstHourPrice !== null ? String(o.firstHourPrice) : '');
    setLaterRate(o && o.laterHourRate !== null ? String(o.laterHourRate) : '');
    setReason(o?.reason ?? '');
    onBreakdownChange(data);
  };

  useEffect(() => {
    if (!allowed || locked) return;
    let cancelled = false;
    adminService.getServiceRequestTimeBreakdown(requestId)
      .then(data => { if (!cancelled && data) sync(data); })
      .catch(() => { /* the parent already shows its own breakdown */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, allowed, locked]);

  if (!allowed) return null;

  if (locked) {
    return (
      <div className={`mt-4 pt-4 border-t ${themeClasses.border}`} data-testid="pricing-override-panel">
        <p className={`text-xs ${themeClasses.text.muted}`}>
          An invoice already exists for this request; pricing can no longer be overridden.
        </p>
      </div>
    );
  }

  const run = async (body: Parameters<typeof adminService.setServiceRequestPricingOverride>[1]) => {
    setBusy(true);
    setError(null);
    try {
      sync(await adminService.setServiceRequestPricingOverride(requestId, body));
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update pricing override');
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    const first = parseOverrideAmount(firstHour, 'First hour price');
    const later = parseOverrideAmount(laterRate, 'Rate for later hours');
    const cleanReason = reason.trim();
    const err = first.error || later.error
      || (first.value === null && later.value === null ? 'Enter a first hour price and/or a rate for later hours' : null)
      || (cleanReason.length < MIN_REASON || cleanReason.length > MAX_REASON ? `Reason is required (${MIN_REASON}-${MAX_REASON} characters)` : null);
    if (err) { setError(err); return; }
    void run({ firstHourPrice: first.value, laterHourRate: later.value, reason: cleanReason });
  };

  return (
    <div className={`mt-4 pt-4 border-t ${themeClasses.border}`} data-testid="pricing-override-panel">
      <p className={`text-sm font-medium ${themeClasses.text.primary} mb-1`}>Pricing override</p>
      <p className={`text-xs ${themeClasses.text.muted} mb-3`}>
        Applies to this request only, before the invoice is generated. Leave a field empty to use the normal rule; 0 waives that part.
      </p>
      {current && (
        <p className="text-xs mb-3 text-amber-700 dark:text-amber-300">
          Price overridden by {current.setByName || 'an employee'}
          {current.setAt ? ` on ${new Date(current.setAt).toLocaleString()}` : ''}: {current.reason}
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        <div>
          <label htmlFor="po-first" className={`block text-xs ${themeClasses.text.secondary} mb-1`}>First hour price ($)</label>
          <input id="po-first" type="text" inputMode="decimal" value={firstHour} disabled={busy}
            onChange={e => setFirstHour(e.target.value)} placeholder="normal rule"
            className={`w-full px-3 py-2 rounded-lg ${themeClasses.input}`} />
        </div>
        <div>
          <label htmlFor="po-later" className={`block text-xs ${themeClasses.text.secondary} mb-1`}>Rate for later hours ($/hr)</label>
          <input id="po-later" type="text" inputMode="decimal" value={laterRate} disabled={busy}
            onChange={e => setLaterRate(e.target.value)} placeholder="normal rule"
            className={`w-full px-3 py-2 rounded-lg ${themeClasses.input}`} />
        </div>
      </div>
      <label htmlFor="po-reason" className={`block text-xs ${themeClasses.text.secondary} mb-1`}>
        Reason (required) <span className="text-red-500">*</span>
      </label>
      <textarea id="po-reason" value={reason} rows={2} maxLength={MAX_REASON} disabled={busy}
        onChange={e => setReason(e.target.value)}
        className={`w-full px-3 py-2 rounded-lg ${themeClasses.input} resize-none mb-3`} />
      {error && <div role="alert" className="mb-3 text-xs text-red-600 dark:text-red-400">{error}</div>}
      <div className="flex flex-col sm:flex-row gap-2">
        <button type="button" onClick={apply} disabled={busy}
          className="px-4 py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:opacity-50 text-sm">
          Apply override
        </button>
        <button type="button" onClick={() => void run({ clear: true })} disabled={busy || !current}
          className={`px-4 py-2 ${themeClasses.bg.secondary} ${themeClasses.text.primary} rounded-lg hover:opacity-80 disabled:opacity-50 text-sm`}>
          Clear override
        </button>
      </div>
    </div>
  );
};

export default PricingOverridePanel;
