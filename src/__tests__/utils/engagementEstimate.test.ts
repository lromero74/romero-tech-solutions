import {
  fillTemplate,
  getFirstHourLine,
  getInvoiceFirstHourCharge,
  getLaterHours,
  isFirstHourPriced,
  EngagementEstimate
} from '../../utils/engagementEstimate';

const applied = (price: number, over: Partial<EngagementEstimate> = {}): EngagementEstimate => ({
  total: 50 + 112.5,
  billableHours: 2.5,
  firstHourCharge: price,
  firstEngagement: { applied: true, firstHourPrice: price, laterHourRate: 75, listTotal: 187.5, savings: 25 },
  ...over
});

describe('getFirstHourLine', () => {
  it('paid first hour is a priced line, not a discount', () => {
    expect(getFirstHourLine(applied(50))).toEqual({ kind: 'paid', price: 50, priceLabel: '$50' });
    expect(getFirstHourLine(applied(49.5))).toMatchObject({ kind: 'paid', priceLabel: '$49.50' });
  });
  it('price 0 is free', () => {
    expect(getFirstHourLine(applied(0, { total: 112.5 }))).toEqual({ kind: 'free' });
  });
  it('offer not applied => none', () => {
    const e = applied(50);
    e.firstEngagement = { ...e.firstEngagement!, applied: false };
    expect(getFirstHourLine(e).kind).toBe('none');
  });
  it('OLD snapshot (no firstEngagement, firstHourDiscount) keeps legacy comp rendering', () => {
    expect(getFirstHourLine({ total: 75, firstHourDiscount: 75 }).kind).toBe('legacyComp');
    expect(isFirstHourPriced({ total: 75, firstHourDiscount: 75 })).toBe(false);
  });
  it('null/none', () => {
    expect(getFirstHourLine(null).kind).toBe('none');
    expect(getFirstHourLine({ total: 10 }).kind).toBe('none');
  });
});

describe('getLaterHours', () => {
  it('remaining hours and cost = total minus flat first-hour price', () => {
    expect(getLaterHours(applied(50))).toEqual({ hours: 1.5, cost: 112.5 });
  });
  it('free first hour: whole total is the later cost', () => {
    expect(getLaterHours(applied(0, { total: 112.5 }))).toEqual({ hours: 1.5, cost: 112.5 });
  });
  it('never negative; 1-hour engagement has no later hours', () => {
    expect(getLaterHours(applied(50, { total: 50, billableHours: 1 }))).toEqual({ hours: 0, cost: 0 });
  });
});

describe('getInvoiceFirstHourCharge', () => {
  it('new invoice with paid first hour', () => {
    expect(getInvoiceFirstHourCharge({ firstEngagement: { applied: true }, firstHourCharge: 50 })).toBe(50);
    expect(getInvoiceFirstHourCharge({ firstEngagement: { applied: true }, firstHourCharge: '49.50' })).toBe(49.5);
  });
  it('0 for old invoices, free first hour, not-applied, missing', () => {
    expect(getInvoiceFirstHourCharge({})).toBe(0);
    expect(getInvoiceFirstHourCharge(null)).toBe(0);
    expect(getInvoiceFirstHourCharge({ firstEngagement: { applied: true }, firstHourCharge: 0 })).toBe(0);
    expect(getInvoiceFirstHourCharge({ firstEngagement: { applied: false }, firstHourCharge: 50 })).toBe(0);
  });
});

describe('fillTemplate', () => {
  it('fills {x} and {{x}}', () => {
    expect(fillTemplate('a {hours} b {{hours}}', { hours: '2' })).toBe('a 2 b 2');
  });
});

import { getInvoicePricingOverride } from '../../utils/engagementEstimate';
describe('getInvoicePricingOverride', () => {
  it('null for old/absent/inactive overrides', () => {
    expect(getInvoicePricingOverride(null)).toBeNull();
    expect(getInvoicePricingOverride({})).toBeNull();
    expect(getInvoicePricingOverride({ override: { applied: false } })).toBeNull();
  });
  it('returns the public parts (reason only when provided)', () => {
    expect(getInvoicePricingOverride({ override: { applied: true, firstHourPrice: 0, laterHourRate: 150 } }))
      .toEqual({ applied: true, firstHourPrice: 0, laterHourRate: 150, reason: null });
  });
});
