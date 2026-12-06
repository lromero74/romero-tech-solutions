/**
 * Types + pure helpers for the server-side engagement cost estimate
 * (GET /api/client/scheduler/estimate; same engine as invoicing).
 * Display components must render these values and never re-do the pricing math.
 */
import { formatOfferPrice } from './firstEngagementOffer';

export interface EstimateTierBlock {
  tierName: string;
  multiplier: number;
  hours: number;
  cost: number;
}

export interface FirstEngagementDetail {
  applied: boolean;
  firstHourPrice: number;
  laterHourRate: number | null;
  listTotal: number;
  savings: number;
}

export interface EngagementEstimate {
  baseRate?: number;
  rateCategoryName?: string;
  durationHours?: number;
  total: number;
  subtotal?: number;
  breakdown?: EstimateTierBlock[];
  billableMinutes?: number;
  billableHours?: number;
  listTotal?: number;
  firstHourCharge?: number;
  firstEngagement?: FirstEngagementDetail;
  // Legacy (stored pre-change invoices / old estimates): first hour comped for free
  firstHourDiscount?: number;
  firstHourCompBreakdown?: { tierName: string; multiplier: number; hours: number; discount: number }[];
  isFirstRequest?: boolean;
  /** Per-request pricing override (amounts only; the reason never leaves the admin payload). */
  override?: { applied: boolean; firstHourPrice: number | null; laterHourRate: number | null };
}

/** Replace both {name} and {{name}} placeholders. */
export const fillTemplate = (template: string, vars: Record<string, string>): string =>
  Object.entries(vars).reduce(
    (acc, [k, v]) => acc.split(`{{${k}}}`).join(v).split(`{${k}}`).join(v),
    template
  );

export const formatHours = (hours: number): string => String(Math.round(hours * 100) / 100);

export const formatMoney = (amount: number): string => `$${amount.toFixed(2)}`;

export type FirstHourLine =
  | { kind: 'paid'; price: number; priceLabel: string }
  | { kind: 'free' }
  | { kind: 'legacyComp' }
  | { kind: 'none' };

/**
 * How the first-hour line must render for an estimate/invoice cost snapshot.
 * Old snapshots (no firstEngagement) with a firstHourDiscount keep the legacy
 * "comped" rendering; the new model never calls a paid first hour a discount.
 */
export const getFirstHourLine = (e: EngagementEstimate | null | undefined): FirstHourLine => {
  if (!e) return { kind: 'none' };
  const fe = e.firstEngagement;
  if (fe) {
    if (!fe.applied) return { kind: 'none' };
    const price = Number.isFinite(e.firstHourCharge as number) ? (e.firstHourCharge as number) : fe.firstHourPrice;
    return price > 0 ? { kind: 'paid', price, priceLabel: formatOfferPrice(price) } : { kind: 'free' };
  }
  if (e.firstHourDiscount && e.firstHourDiscount > 0) return { kind: 'legacyComp' };
  return { kind: 'none' };
};

/** Hours billed after the first hour, and what they cost (total minus the flat first-hour price). */
export const getLaterHours = (e: EngagementEstimate): { hours: number; cost: number } => {
  const billable = e.billableHours ?? (e.billableMinutes !== undefined ? e.billableMinutes / 60 : e.durationHours ?? 0);
  const first = getFirstHourLine(e);
  const firstCharge = first.kind === 'paid' ? first.price : 0;
  return {
    hours: Math.max(0, Math.round((billable - 1) * 100) / 100),
    cost: Math.max(0, Math.round((e.total - firstCharge) * 100) / 100)
  };
};

/**
 * Flat first-hour price charged on an invoice, from its actual_hours_breakdown
 * snapshot. 0 for old invoices (no firstEngagement), for the free first hour,
 * and when the offer did not apply. The Standard/Premium/Emergency lines of a
 * new invoice sum to subtotal MINUS this amount.
 */
export const getInvoiceFirstHourCharge = (
  breakdown: { firstEngagement?: { applied?: boolean }; firstHourCharge?: number | string } | null | undefined
): number => {
  if (!breakdown || !breakdown.firstEngagement || !breakdown.firstEngagement.applied) return 0;
  const charge = Number(breakdown.firstHourCharge);
  return Number.isFinite(charge) && charge > 0 ? charge : 0;
};

/**
 * Per-request pricing override recorded on an invoice snapshot, or null. `reason`
 * is only present in ADMIN payloads (the client API strips internal notes).
 */
export interface InvoicePricingOverride {
  applied: true;
  firstHourPrice: number | null;
  laterHourRate: number | null;
  reason?: string | null;
}
export const getInvoicePricingOverride = (
  breakdown: { override?: { applied?: boolean; firstHourPrice?: number | null; laterHourRate?: number | null; reason?: string | null } } | null | undefined
): InvoicePricingOverride | null => {
  const o = breakdown?.override;
  if (!o || o.applied !== true) return null;
  return { applied: true, firstHourPrice: o.firstHourPrice ?? null, laterHourRate: o.laterHourRate ?? null, reason: o.reason ?? null };
};

/**
 * True when the first-engagement offer applied (paid or free first hour). The
 * per-tier list breakdown then does not add up to the total, so display code
 * shows the first-hour line + remaining hours instead of the list lines.
 */
export const isFirstHourPriced = (e: EngagementEstimate | null | undefined): boolean => {
  const kind = getFirstHourLine(e).kind;
  return kind === 'paid' || kind === 'free';
};
