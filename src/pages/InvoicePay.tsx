import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiService } from '../services/apiService';
import { extractPayToken, isStripeCheckoutUrl, navigateTo } from '../utils/payLink';
import { getInvoiceFirstHourCharge, getInvoicePricingOverride, isFirstHourPriced, fillTemplate } from '../utils/engagementEstimate';
import {
  FirstEngagementEstimateLines,
  FirstEngagementHoursNote,
  FirstEngagementTableRow,
  getInvoiceTotalBillableHours,
  BookingEstimateHeading,
  BookingEstimateNote,
  ManualBadge,
  isManualSession,
  anySessionManual,
  InvoiceSessionsFootnote,
  InvoiceRateTierFootnote
} from '../components/shared/FirstEngagementInvoiceParts';

// Public page (no login, no language context): English strings live in one object for later i18n.
export const PAY_STRINGS = {
  title: 'Pay invoice - Romero Tech Solutions',
  company: 'Romero Tech Solutions',
  invoice: 'Invoice',
  issued: 'Issued',
  due: 'Due',
  billedTo: 'Billed to',
  resolution: 'Resolution summary',
  workSessions: 'Work sessions',
  rateTierHeading: 'Cost breakdown by rate tier',
  tierCols: { tier: 'Rate tier', hours: 'Hours', rate: 'Rate', amount: 'Amount' },
  subtotal: 'Subtotal',
  tax: 'Tax ({percentage}%)',
  total: 'Total due',
  totalBillable: 'Total billable',
  hours: 'hours',
  payButton: 'Pay {amount} by card',
  redirecting: 'Redirecting to secure checkout...',
  loading: 'Loading your invoice...',
  invalid: 'This payment link is not valid or has expired.',
  contact: 'Contact billing@romerotechsolutions.com',
  paidHeading: 'Paid - thank you',
  paidOn: 'Payment received {date}.',
  notPayable: 'This invoice cannot be paid online.',
  returned: 'Payment received - it can take a moment to appear; you will get a receipt from Stripe.',
  networkError: 'We could not reach the server. Please check your connection and try again.',
  checkoutError: 'We could not start the payment. Please try again.',
  unsafeRedirect: 'We could not start a secure checkout. Please contact billing.',
  retry: 'Try again',
  standard: 'Standard (1.0x)',
  premium: 'Premium (1.5x)',
  emergency: 'Emergency (2.0x)',
  baseRate: 'Base Rate ({category}): {rate}/hr',
  estimatedTotal: 'Estimated Total*: {amount}'
} as const;

const POLL_MS = 3000;
const MAX_POLLS = 5;

type Tier = { hours?: number | string | null; rate?: number | string | null; cost?: number | string | null };
interface PayInvoice {
  invoiceNumber: string;
  issueDate?: string | null;
  dueDate?: string | null;
  billedTo?: string | null;
  workDescription?: string | null;
  manualEntryStarts?: string[];
  lineItems: {
    standard: Tier; premium: Tier; emergency: Tier;
    waivedHours?: number | string | null;
    isFirstServiceRequest?: boolean | null;
    costEstimate?: any;
    actualHoursBreakdown?: any;
  };
  subtotal: number | string;
  taxRate: number | string;
  taxAmount: number | string;
  totalAmount: number | string;
  paymentStatus: string;
  paymentDate?: string | null;
  payable: boolean;
}

type ViewState = 'loading' | 'ready' | 'invalid' | 'error';

const num = (v: unknown): number => {
  const n = parseFloat(String(v ?? 0));
  return Number.isFinite(n) ? n : 0;
};
const money = (v: unknown): string => `$${num(v).toFixed(2)}`;
const formatDate = (v?: string | null): string => {
  if (!v) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const detectDark = (): boolean => {
  try {
    const saved = localStorage.getItem('client-theme');
    return saved === 'dark' || (!saved && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  } catch {
    return false;
  }
};

const InvoicePay: React.FC = () => {
  // The token lives only in a ref: never state that is rendered, never persisted, never sent anywhere but the pay API.
  const tokenRef = useRef<string | null>(extractPayToken(window.location.pathname));
  const returnedFromStripe = new URLSearchParams(window.location.search).get('paid') === '1';
  const isDark = detectDark();

  const [view, setView] = useState<ViewState>(tokenRef.current ? 'loading' : 'invalid');
  const [invoice, setInvoice] = useState<PayInvoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const pollsLeft = useRef(returnedFromStripe ? MAX_POLLS : 0);
  const [pollTick, setPollTick] = useState(0);

  // Title + privacy meta (restored on unmount).
  useEffect(() => {
    const prevTitle = document.title;
    document.title = PAY_STRINGS.title;
    const added: HTMLMetaElement[] = [];
    for (const [name, content] of [['referrer', 'no-referrer'], ['robots', 'noindex, nofollow']]) {
      const el = document.createElement('meta');
      el.name = name; el.content = content;
      document.head.appendChild(el);
      added.push(el);
    }
    return () => { document.title = prevTitle; added.forEach(el => el.remove()); };
  }, []);

  const load = useCallback(async (): Promise<PayInvoice | null> => {
    const token = tokenRef.current;
    if (!token) return null;
    try {
      const data = await apiService.get<PayInvoice & { success?: boolean }>(`/public/pay/${token}`, { skipAuth: true });
      setInvoice(data);
      setView('ready');
      return data;
    } catch (e) {
      const status = (e as { status?: number }).status;
      setView(status === 404 || status === 400 ? 'invalid' : 'error');
      return null;
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // After returning from Stripe the webhook may land a moment later: re-poll a few times.
  useEffect(() => {
    if (view !== 'ready' || !invoice || invoice.paymentStatus === 'paid' || pollsLeft.current <= 0) return;
    const id = setTimeout(() => {
      pollsLeft.current -= 1;
      void load().finally(() => setPollTick(n => n + 1));
    }, POLL_MS);
    return () => clearTimeout(id);
  }, [view, invoice, load, pollTick]);

  const handlePay = async () => {
    const token = tokenRef.current;
    if (!token || busy) return;
    setBusy(true);
    setActionError('');
    try {
      await apiService.refreshCsrfToken(); // GET /csrf-token (sets the cookie + returns the header value)
      const res = await apiService.post<{ url?: unknown }>(`/public/pay/${token}/checkout`, undefined, { skipAuth: true });
      if (!isStripeCheckoutUrl(res?.url)) {
        setActionError(PAY_STRINGS.unsafeRedirect);
        setBusy(false);
        return;
      }
      navigateTo(res.url);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'ALREADY_PAID' || code === 'NOT_PAYABLE') {
        await load();
      } else {
        setActionError(PAY_STRINGS.checkoutError);
      }
      setBusy(false);
    }
  };

  const shell = (children: React.ReactNode) => (
    <div className={`min-h-screen px-3 py-6 sm:px-6 ${isDark ? 'bg-gray-900 text-white' : 'bg-gray-50 text-gray-900'}`}>
      <div className="mx-auto w-full max-w-2xl">
        <h1 className="text-xl font-bold mb-4">{PAY_STRINGS.company}</h1>
        {children}
      </div>
    </div>
  );
  const card = isDark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200';
  const muted = isDark ? 'text-gray-400' : 'text-gray-600';
  const strong = isDark ? 'text-white' : 'text-gray-900';

  if (view === 'loading') {
    return shell(<p role="status" className={muted}>{PAY_STRINGS.loading}</p>);
  }
  if (view === 'invalid' || (view === 'ready' && !invoice)) {
    return shell(
      <div role="alert" className={`rounded-lg border p-4 ${card}`}>
        <p className="font-semibold">{PAY_STRINGS.invalid}</p>
        <p className={`mt-2 text-sm ${muted}`}>{PAY_STRINGS.contact}</p>
      </div>
    );
  }
  if (view === 'error' || !invoice) {
    return shell(
      <div role="alert" className={`rounded-lg border p-4 ${card}`}>
        <p>{PAY_STRINGS.networkError}</p>
        <button type="button" onClick={() => { setView('loading'); void load(); }}
          className="mt-3 px-4 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700">{PAY_STRINGS.retry}</button>
      </div>
    );
  }

  const li = invoice.lineItems;
  const breakdown = li.actualHoursBreakdown ?? null;
  const costEstimate = li.costEstimate ?? null;
  const firstHourCharge = getInvoiceFirstHourCharge(breakdown);
  const pricingAdjusted = !!getInvoicePricingOverride(breakdown);
  const isPaid = invoice.paymentStatus === 'paid';
  const sessions: Array<{ startTime: string; endTime: string; isManual?: boolean }> = Array.isArray(breakdown?.timeEntries) ? breakdown.timeEntries : [];
  const taxRate = num(invoice.taxRate);
  const asTierInvoice = {
    standard_hours: li.standard.hours, premium_hours: li.premium.hours, emergency_hours: li.emergency.hours
  };
  const tiers: Array<[string, Tier]> = [
    [PAY_STRINGS.standard, li.standard], [PAY_STRINGS.premium, li.premium], [PAY_STRINGS.emergency, li.emergency]
  ];
  const tc = (c: string) => `px-3 py-2 text-sm ${c}`;

  return shell(
    <>
      {isPaid ? (
        <div role="status" className="rounded-lg border border-green-300 bg-green-50 text-green-800 p-4 mb-4">
          <p className="font-semibold">{PAY_STRINGS.paidHeading}</p>
          {formatDate(invoice.paymentDate) && <p className="text-sm">{fillTemplate(PAY_STRINGS.paidOn, { date: formatDate(invoice.paymentDate) })}</p>}
        </div>
      ) : returnedFromStripe && (
        <div role="status" className="rounded-lg border border-blue-300 bg-blue-50 text-blue-800 p-4 mb-4">{PAY_STRINGS.returned}</div>
      )}

      <div className={`rounded-lg border p-4 mb-4 ${card}`}>
        <div className="flex flex-wrap justify-between gap-2">
          <div>
            <p className={`text-sm ${muted}`}>{PAY_STRINGS.invoice}</p>
            <p className="text-lg font-bold">{invoice.invoiceNumber}</p>
          </div>
          <div className="text-sm sm:text-right">
            {formatDate(invoice.issueDate) && <p><span className={muted}>{PAY_STRINGS.issued}: </span>{formatDate(invoice.issueDate)}</p>}
            {formatDate(invoice.dueDate) && <p><span className={muted}>{PAY_STRINGS.due}: </span>{formatDate(invoice.dueDate)}</p>}
          </div>
        </div>
        {invoice.billedTo && (
          <p className="mt-3 text-sm"><span className={muted}>{PAY_STRINGS.billedTo}: </span><span className="font-semibold">{invoice.billedTo}</span></p>
        )}
      </div>

      {invoice.workDescription && (
        <div className={`rounded-lg border p-4 mb-4 ${card}`}>
          <h2 className="text-sm font-semibold mb-2">{PAY_STRINGS.resolution}</h2>
          <p className={`text-sm whitespace-pre-wrap ${muted}`}>{invoice.workDescription}</p>
        </div>
      )}

      {sessions.length > 0 && (
        <div className={`rounded-lg border p-4 mb-4 ${card}`}>
          <h2 className="text-sm font-semibold mb-2">{PAY_STRINGS.workSessions}</h2>
          <div className="space-y-1">
            {sessions.map((entry, idx) => {
              const start = new Date(entry.startTime); const end = new Date(entry.endTime);
              const mins = Math.round((end.getTime() - start.getTime()) / 60000);
              return (
                <div key={idx} className={`text-sm ${muted}`}>
                  <span className="font-medium">{start.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                  {' • '}
                  {start.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}
                  {' - '}
                  {end.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}
                  <span className="ml-2">({mins >= 60 ? `${Math.floor(mins / 60)}h ` : ''}{mins % 60}m)</span>
                  {isManualSession(entry, invoice.manualEntryStarts) && <ManualBadge />}
                </div>
              );
            })}
          </div>
          <p className={`text-xs italic mt-2 ${muted}`}>
            <InvoiceSessionsFootnote anyManual={anySessionManual(sessions, invoice.manualEntryStarts)} audience="client" />
          </p>
        </div>
      )}

      {costEstimate && (
        <div className={`rounded-lg border p-4 mb-4 ${isDark ? 'bg-green-900/20 border-green-800' : 'bg-green-50 border-green-200'}`}>
          <h2 className="text-sm font-semibold mb-2"><BookingEstimateHeading estimate={costEstimate} /></h2>
          {costEstimate.baseRate != null && (
            <div className="text-xs mb-1">{fillTemplate(PAY_STRINGS.baseRate, { category: String(costEstimate.rateCategoryName || 'Standard'), rate: `$${costEstimate.baseRate}` })}</div>
          )}
          {Array.isArray(costEstimate.breakdown) && !isFirstHourPriced(costEstimate) && costEstimate.breakdown.map((block: any, idx: number) => (
            <div key={idx} className="text-xs">{block.hours}h {block.tierName} @ {block.multiplier}x = {money(block.cost)}</div>
          ))}
          <FirstEngagementEstimateLines estimate={costEstimate} isDark={isDark} />
          {costEstimate.total != null && (
            <div className="mt-1 pt-1 border-t text-sm font-semibold">{fillTemplate(PAY_STRINGS.estimatedTotal, { amount: money(costEstimate.total) })}</div>
          )}
          <div className="text-xs mt-1 italic">* <BookingEstimateNote /></div>
        </div>
      )}

      <div className={`rounded-lg border p-4 mb-4 ${card}`}>
        <FirstEngagementHoursNote
          firstHourCharge={firstHourCharge}
          isFirstServiceRequest={!!li.isFirstServiceRequest}
          waivedHours={li.waivedHours}
          isDark={isDark}
          pricingAdjusted={pricingAdjusted}
        />
        <h2 className="text-sm font-semibold mb-2">{PAY_STRINGS.rateTierHeading}</h2>
        <div className={`overflow-x-auto border rounded-lg ${isDark ? 'border-gray-600' : 'border-gray-200'}`}>
          <table className="w-full">
            <thead className={isDark ? 'bg-gray-700' : 'bg-gray-100'}>
              <tr>
                <th className={`${tc(strong)} text-left font-semibold`}>{PAY_STRINGS.tierCols.tier}</th>
                <th className={`${tc(strong)} text-right font-semibold`}>{PAY_STRINGS.tierCols.hours}</th>
                <th className={`${tc(strong)} text-right font-semibold`}>{PAY_STRINGS.tierCols.rate}</th>
                <th className={`${tc(strong)} text-right font-semibold`}>{PAY_STRINGS.tierCols.amount}</th>
              </tr>
            </thead>
            <tbody className={`divide-y ${isDark ? 'divide-gray-600' : 'divide-gray-200'}`}>
              <FirstEngagementTableRow firstHourCharge={firstHourCharge} isDark={isDark} pricingAdjusted={pricingAdjusted} />
              {tiers.filter(([, t]) => num(t.hours) > 0).map(([label, t]) => (
                <tr key={label} className={isDark ? 'bg-gray-800' : 'bg-white'}>
                  <td className={tc(strong)}>{label}</td>
                  <td className={`${tc(strong)} text-right`}>{num(t.hours).toFixed(2)}</td>
                  <td className={`${tc(strong)} text-right`}>{money(t.rate)}</td>
                  <td className={`${tc(strong)} text-right font-semibold`}>{money(t.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={`text-xs mt-2 italic ${muted}`}><InvoiceRateTierFootnote breakdown={breakdown} /></p>
        <p className={`text-xs mt-2 ${muted}`}>
          {PAY_STRINGS.totalBillable}: <span className={`font-bold ${strong}`}>{getInvoiceTotalBillableHours(asTierInvoice, breakdown).toFixed(2)} {PAY_STRINGS.hours}</span>
        </p>
      </div>

      <div className={`rounded-lg border p-4 mb-4 ${card}`}>
        <div className="max-w-sm ml-auto space-y-2 text-sm">
          <div className="flex justify-between"><span className={muted}>{PAY_STRINGS.subtotal}</span><span className="font-semibold">{money(invoice.subtotal)}</span></div>
          {taxRate > 0 && (
            <div className="flex justify-between">
              <span className={muted}>{fillTemplate(PAY_STRINGS.tax, { percentage: (taxRate * 100).toFixed(2) })}</span>
              <span className="font-semibold">{money(invoice.taxAmount)}</span>
            </div>
          )}
          <div className={`flex justify-between pt-2 border-t-2 ${isDark ? 'border-gray-600' : 'border-gray-300'}`}>
            <span className="text-lg font-bold">{PAY_STRINGS.total}</span>
            <span className="text-lg font-bold">{money(invoice.totalAmount)}</span>
          </div>
        </div>
      </div>

      {!isPaid && (
        invoice.payable ? (
          <div>
            <button
              type="button"
              onClick={handlePay}
              disabled={busy}
              className="w-full py-3 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {busy ? PAY_STRINGS.redirecting : fillTemplate(PAY_STRINGS.payButton, { amount: money(invoice.totalAmount) })}
            </button>
            {actionError && <p role="alert" className="mt-3 text-sm text-red-600">{actionError}</p>}
          </div>
        ) : (
          <div role="status" className={`rounded-lg border p-4 ${card}`}>
            <p>{PAY_STRINGS.notPayable}</p>
            <p className={`mt-1 text-sm ${muted}`}>{PAY_STRINGS.contact}</p>
          </div>
        )
      )}
    </>
  );
};

export default InvoicePay;
