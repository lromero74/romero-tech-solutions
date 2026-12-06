import React from 'react';
import {
  getInvoiceFirstHourCharge,
  getInvoicePricingOverride,
  fillTemplate,
  formatHours,
  formatMoney,
  getFirstHourLine,
  getLaterHours
} from '../../utils/engagementEstimate';
import type { EngagementEstimate } from '../../utils/engagementEstimate';
import { formatOfferPrice } from '../../utils/firstEngagementOffer';

/**
 * Invoice-display pieces for the first-engagement offer, shared by the client
 * invoice list and the admin invoice screens. Stored OLD invoices (no
 * firstEngagement field) keep their original "comp / waived" rendering.
 * `t` is optional (admin screens are English-only).
 */
type TFn = (key: string, params?: any, fallback?: string) => string;
// English-only fallback (admin screens): interpolate {x} / {{x}} params into the default text.
const defaultT: TFn = (key, params, fallback) =>
  params && typeof params === 'object'
    ? fillTemplate(fallback || key, Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])))
    : fallback || key;

/** Lines inside the "Original Cost Estimate" box, after the tier breakdown. */
export const FirstEngagementEstimateLines: React.FC<{
  estimate: EngagementEstimate;
  /** true/false = explicit theme; omit to use tailwind `dark:` classes */
  isDark?: boolean;
  /** text size class, default text-xs */
  size?: 'text-xs' | 'text-sm';
  t?: TFn;
}> = ({ estimate, isDark, size = 'text-xs', t = defaultT }) => {
  const first = getFirstHourLine(estimate);
  const auto = isDark === undefined;
  const tone = auto ? 'text-green-700 dark:text-green-300' : isDark ? 'text-green-300' : 'text-green-700';
  const rule = auto ? 'border-green-200 dark:border-green-700' : isDark ? 'border-green-700' : 'border-green-200';

  if (first.kind === 'paid' || first.kind === 'free') {
    const later = getLaterHours(estimate);
    const ov = estimate.override?.applied ? estimate.override : null;
    const laterRate = ov?.laterHourRate ?? null;
    let firstText: string;
    if (ov) {
      firstText = first.kind === 'paid'
        ? fillTemplate(t('estimate.overrideFirstHour', undefined, 'First hour: {price}'), { price: first.priceLabel })
        : t('estimate.overrideFirstHourFree', undefined, 'First hour: free');
    } else {
      firstText = first.kind === 'paid'
        ? fillTemplate(t('invoices.firstEngagementHour', undefined, 'First hour of your first engagement: {price}'), { price: first.priceLabel })
        : t('invoices.firstEngagementHourFree', undefined, 'First hour free');
    }
    return (
      <>
        <div className={`${size} mt-1 pt-1 border-t ${rule} ${tone}`}>{firstText}</div>
        {later.hours > 0 && (
          <div className={`${size} ${tone}`}>
            {laterRate !== null
              ? fillTemplate(t('estimate.overrideLaterHours', undefined, 'Remaining {hours}h at {rate}/hr'), { hours: formatHours(later.hours), rate: formatMoney(laterRate) })
              : fillTemplate(t('invoices.laterHours', undefined, 'Remaining {hours}h'), { hours: formatHours(later.hours) })} = {formatMoney(later.cost)}
          </div>
        )}
        {ov && <div className={`${size} italic ${tone}`}>{t('estimate.pricingAdjusted', undefined, 'Pricing adjusted')}</div>}
      </>
    );
  }

  if (first.kind === 'legacyComp' && estimate.firstHourDiscount) {
    return (
      <>
        <div className={`${size} mt-1 pt-1 border-t ${rule} ${tone}`}>
          Subtotal: ${estimate.subtotal?.toFixed(2)}
        </div>
        <div className={`${size} font-medium mb-1 ${tone}`}>
          {t('invoices.firstHourComp', undefined, '🎁 First Hour Comp (New Client):')}
        </div>
        {estimate.firstHourCompBreakdown?.map((compBlock, idx) => (
          <div key={idx} className={`${size} ml-4 ${tone}`}>
            • {compBlock.hours}h {compBlock.tierName} @ {compBlock.multiplier}x = -${compBlock.discount.toFixed(2)}
          </div>
        ))}
        {estimate.firstHourCompBreakdown && estimate.firstHourCompBreakdown.length > 1 && (
          <div className={`${size} font-medium ml-4 ${tone}`}>
            Total Discount: -${estimate.firstHourDiscount.toFixed(2)}
          </div>
        )}
      </>
    );
  }
  return null;
};

/** Top of the "Actual Billable Hours" box: paid first hour OR the old waived note. */
export const FirstEngagementHoursNote: React.FC<{
  firstHourCharge: number;
  isFirstServiceRequest: boolean;
  waivedHours: number | string | null | undefined;
  isDark: boolean;
  /** Invoice carries a per-request pricing override: show the actual first-hour charge. */
  pricingAdjusted?: boolean;
  /** Internal note: pass ONLY on employee/admin screens, never to clients. */
  adjustedReason?: string | null;
  t?: TFn;
}> = ({ firstHourCharge, isFirstServiceRequest, waivedHours, isDark, pricingAdjusted = false, adjustedReason, t = defaultT }) => {
  const rule = isDark ? 'border-purple-700' : 'border-purple-300';
  if (pricingAdjusted) {
    return (
      <div className={`mb-3 pb-3 border-b ${rule}`}>
        <p className={`text-sm font-medium ${isDark ? 'text-purple-100' : 'text-purple-900'}`}>
          {firstHourCharge > 0
            ? fillTemplate(t('invoices.firstHourPriced', undefined, 'First hour: {price}'), { price: formatOfferPrice(firstHourCharge) })
            : t('invoices.firstHourFreeShort', undefined, 'First hour: free')}
        </p>
        <p className={`text-xs ${isDark ? 'text-purple-300' : 'text-purple-700'}`}>
          {t('invoices.pricingAdjusted', undefined, 'Pricing adjusted')}
          {adjustedReason ? ` - ${adjustedReason}` : ''}
        </p>
      </div>
    );
  }
  if (firstHourCharge > 0) {
    return (
      <div className={`mb-3 pb-3 border-b ${rule}`}>
        <p className={`text-sm font-medium ${isDark ? 'text-purple-100' : 'text-purple-900'}`}>
          {fillTemplate(t('invoices.firstEngagementHour', undefined, 'First hour of your first engagement: {price}'), { price: formatOfferPrice(firstHourCharge) })}
        </p>
      </div>
    );
  }
  const waived = parseFloat(String(waivedHours || 0));
  if (isFirstServiceRequest && waived > 0) {
    return (
      <div className={`mb-3 pb-3 border-b ${rule}`}>
        <p className={`text-xs mb-1 ${isDark ? 'text-purple-300' : 'text-purple-700'}`}>
          {t('invoices.firstServiceDiscount', undefined, 'First Service Request Discount:')}
        </p>
        <p className={`text-sm font-medium ${isDark ? 'text-green-400' : 'text-green-600'}`}>
          {t('invoices.newClientWaived', { hours: waived.toFixed(2) }, 'New Client Assessment - Waived: {hours} hours')}
        </p>
      </div>
    );
  }
  return null;
};

/** Priced row for the "Cost Breakdown by Rate Tier" table so the lines add up to the subtotal. */
export const FirstEngagementTableRow: React.FC<{
  firstHourCharge: number;
  isDark: boolean;
  pricingAdjusted?: boolean;
  t?: TFn;
}> = ({ firstHourCharge, isDark, pricingAdjusted = false, t = defaultT }) => {
  if (!(firstHourCharge > 0) && !pricingAdjusted) return null;
  const text = isDark ? 'text-white' : 'text-gray-900';
  return (
    <tr className={isDark ? 'bg-gray-800' : 'bg-white'}>
      <td className={`px-4 py-3 text-sm ${text}`}>
        {pricingAdjusted
          ? t('invoices.firstHourAdjustedLabel', undefined, 'First hour (pricing adjusted)')
          : t('invoices.firstEngagementHourLabel', undefined, 'First hour of your first engagement')}
      </td>
      <td className={`px-4 py-3 text-sm text-right ${text}`}>1.00</td>
      <td className={`px-4 py-3 text-sm text-right ${text}`}>{t('invoices.flatPrice', undefined, 'Flat')}</td>
      <td className={`px-4 py-3 text-sm text-right font-semibold ${text}`}>{firstHourCharge > 0 ? `$${firstHourCharge.toFixed(2)}` : t('invoices.freeLabel', undefined, 'Free')}</td>
    </tr>
  );
};

/**
 * Total billable hours of an invoice. With a flat first hour (offer or override)
 * the Standard/Premium/Emergency columns only hold the hours AFTER that hour, so
 * they can read 0 even though 1h was billed: use the snapshot's billableMinutes
 * (full billed quantity), else tier hours + the 1h flat hour. Otherwise the tier sum.
 */
export const getInvoiceTotalBillableHours = (
  invoice: { standard_hours?: number | string | null; premium_hours?: number | string | null; emergency_hours?: number | string | null },
  breakdown: any
): number => {
  const tiers = ['standard_hours', 'premium_hours', 'emergency_hours']
    .reduce((sum, k) => sum + (parseFloat(String((invoice as any)?.[k] ?? 0)) || 0), 0);
  const flat = getInvoiceFirstHourCharge(breakdown) > 0 || !!getInvoicePricingOverride(breakdown);
  if (!flat) return tiers;
  const minutes = Number(breakdown?.billableMinutes);
  return Number.isFinite(minutes) && minutes > 0 ? minutes / 60 : tiers + 1;
};
