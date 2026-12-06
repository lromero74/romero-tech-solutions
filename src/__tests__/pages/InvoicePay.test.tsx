import React from 'react';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../services/apiService', () => ({
  __esModule: true,
  apiService: { get: jest.fn(), post: jest.fn(), refreshCsrfToken: jest.fn() },
  default: {},
}));
jest.mock('../../utils/payLink', () => ({
  ...jest.requireActual('../../utils/payLink'),
  navigateTo: jest.fn(),
}));

import { apiService } from '../../services/apiService';
import { navigateTo, isStripeCheckoutUrl, extractPayToken } from '../../utils/payLink';
import InvoicePay from '../../pages/InvoicePay';

const get = apiService.get as jest.Mock;
const post = apiService.post as jest.Mock;
const csrf = apiService.refreshCsrfToken as jest.Mock;
const nav = navigateTo as jest.Mock;

const TOKEN = 'Zq3_pay-LINK-secret-token-0123456789abcdefg';
const open = (qs = '') => window.history.pushState({}, '', `/pay/${TOKEN}${qs}`);

const PAYLOAD = {
  success: true, invoiceNumber: 'INV-20261206-0001', issueDate: '2026-12-06', dueDate: '2027-01-05',
  billedTo: 'Ann Lee', manualEntryStarts: ['2026-12-07T02:00:00.000Z'], workDescription: null,
  lineItems: {
    standard: { hours: '0.00', rate: '100.00', cost: '0.00' },
    premium: { hours: '0.00', rate: '150.00', cost: '0.00' },
    emergency: { hours: '0.00', rate: '200.00', cost: '0.00' },
    waivedHours: '0', isFirstServiceRequest: true,
    costEstimate: { total: 100, baseRate: 100, durationHours: 3, breakdown: [] },
    actualHoursBreakdown: {
      firstHourCharge: 50, firstEngagement: { applied: true, firstHourPrice: 50 }, billableMinutes: 60,
      timeEntries: [{ startTime: '2026-12-07T02:00:00.000Z', endTime: '2026-12-07T03:00:00.000Z' }],
    },
  },
  subtotal: '50.00', taxRate: '0', taxAmount: '0.00', totalAmount: '50.00', paymentStatus: 'due', payable: true,
};

beforeEach(() => { get.mockReset(); post.mockReset(); csrf.mockReset().mockResolvedValue(undefined); nav.mockReset(); open(); });
afterEach(() => { jest.useRealTimers(); });

describe('InvoicePay page', () => {
  it('renders the invoice with flat first hour, booking estimate label and manual badge', async () => {
    get.mockResolvedValue(PAYLOAD);
    render(<InvoicePay />);
    expect(await screen.findByText('INV-20261206-0001')).toBeInTheDocument();
    expect(screen.getByText('Ann Lee')).toBeInTheDocument();
    expect(screen.getAllByText(/First hour of your first engagement/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Booking estimate \(3h slot\)/)).toBeInTheDocument();
    expect(screen.getByText('Manually entered')).toBeInTheDocument();
    expect(screen.getByText(/Includes time entered manually/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay $50.00 by card' })).toBeEnabled();
    expect(get).toHaveBeenCalledWith(`/public/pay/${TOKEN}`, { skipAuth: true });
    expect(document.title).toBe('Pay invoice - Romero Tech Solutions');
  });

  it('shows the resolution summary as a labeled block that keeps line breaks (and escapes markup)', async () => {
    get.mockResolvedValue({ ...PAYLOAD, workDescription: 'Walked the home.\nSecond line <b>bold</b>' });
    const { container } = render(<InvoicePay />);
    await screen.findByText('INV-20261206-0001');
    expect(screen.getByText('Resolution summary')).toBeInTheDocument();
    const body = screen.getByText(/Walked the home/);
    expect(body.className).toContain('whitespace-pre-wrap');
    expect(body.textContent).toBe('Walked the home.\nSecond line <b>bold</b>');
    expect(container.querySelector('b')).toBeNull();
  });

  it('never renders the token or stores it', async () => {
    get.mockResolvedValue(PAYLOAD);
    const { container } = render(<InvoicePay />);
    await screen.findByText('INV-20261206-0001');
    expect(container.innerHTML).not.toContain(TOKEN);
    expect(document.head.innerHTML).not.toContain(TOKEN);
    expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
    expect(document.head.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe('no-referrer');
  });

  it('pay click: CSRF refresh, then POST, then redirects to checkout.stripe.com', async () => {
    get.mockResolvedValue(PAYLOAD);
    const order: string[] = [];
    csrf.mockImplementation(async () => { order.push('csrf'); });
    post.mockImplementation(async () => { order.push('post'); return { success: true, url: 'https://checkout.stripe.com/c/pay/cs_live_abc' }; });
    render(<InvoicePay />);
    fireEvent.click(await screen.findByRole('button', { name: /Pay \$50.00/ }));
    await waitFor(() => expect(nav).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_live_abc'));
    expect(order).toEqual(['csrf', 'post']);
    expect(post).toHaveBeenCalledWith(`/public/pay/${TOKEN}/checkout`, undefined, { skipAuth: true });
  });

  it.each([
    'https://evil.example/x', 'javascript:alert(1)', 'http://checkout.stripe.com/c/1', 'https://checkout.stripe.com.evil.example/c',
    'https://user@checkout.stripe.com/c', 'data:text/html,hi', '', undefined,
  ])('does NOT redirect to %p and shows an error', async (url) => {
    get.mockResolvedValue(PAYLOAD);
    post.mockResolvedValue({ success: true, url });
    render(<InvoicePay />);
    fireEvent.click(await screen.findByRole('button', { name: /Pay \$50.00/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/secure checkout/);
    expect(nav).not.toHaveBeenCalled();
  });

  it('checkout failure shows an inline error and re-enables the button', async () => {
    get.mockResolvedValue(PAYLOAD);
    post.mockRejectedValue(Object.assign(new Error('x'), { status: 502 }));
    render(<InvoicePay />);
    fireEvent.click(await screen.findByRole('button', { name: /Pay \$50.00/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not start the payment/i);
    expect(screen.getByRole('button', { name: /Pay \$50.00/ })).toBeEnabled();
    expect(nav).not.toHaveBeenCalled();
  });

  it('invalid / expired token (404) shows a generic message and contact line', async () => {
    get.mockRejectedValue(Object.assign(new Error('nope'), { status: 404 }));
    render(<InvoicePay />);
    expect(await screen.findByText(/not valid or has expired/)).toBeInTheDocument();
    expect(screen.getByText(/billing@romerotechsolutions.com/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay/ })).toBeNull();
  });

  it('malformed path never calls the API', () => {
    window.history.pushState({}, '', '/pay/short');
    render(<InvoicePay />);
    expect(screen.getByText(/not valid or has expired/)).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
  });

  it('network error shows an inline retry', async () => {
    get.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(PAYLOAD);
    render(<InvoicePay />);
    expect(await screen.findByText(/could not reach the server/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('INV-20261206-0001')).toBeInTheDocument();
  });

  it('already paid shows a green thank-you with the date and no pay button', async () => {
    get.mockResolvedValue({ ...PAYLOAD, paymentStatus: 'paid', payable: false, paymentDate: '2026-12-08T15:00:00.000Z' });
    render(<InvoicePay />);
    expect(await screen.findByText(/Paid - thank you/)).toBeInTheDocument();
    expect(screen.getByText(/Payment received Dec 8, 2026/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay/ })).toBeNull();
  });

  it('not payable shows a message instead of the button', async () => {
    get.mockResolvedValue({ ...PAYLOAD, paymentStatus: 'comped', payable: false });
    render(<InvoicePay />);
    expect(await screen.findByText(/cannot be paid online/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay \$/ })).toBeNull();
  });

  it('?paid=1 shows the receipt note and re-polls every 3s until paid', async () => {
    open('?paid=1');
    jest.useFakeTimers();
    get.mockResolvedValueOnce(PAYLOAD).mockResolvedValueOnce(PAYLOAD)
      .mockResolvedValue({ ...PAYLOAD, paymentStatus: 'paid', payable: false });
    render(<InvoicePay />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText(/receipt from Stripe/)).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(get).toHaveBeenCalledTimes(2);
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(get).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/Paid - thank you/)).toBeInTheDocument();
    await act(async () => { jest.advanceTimersByTime(30000); });
    expect(get).toHaveBeenCalledTimes(3); // stops once paid
  });

  it('?paid=1 polling is bounded', async () => {
    open('?paid=1');
    jest.useFakeTimers();
    get.mockResolvedValue(PAYLOAD);
    render(<InvoicePay />);
    await act(async () => { await Promise.resolve(); });
    for (let i = 0; i < 12; i++) await act(async () => { jest.advanceTimersByTime(3000); });
    expect(get.mock.calls.length).toBe(6); // initial + 5 re-polls
  });
});

describe('payLink helpers', () => {
  it('extractPayToken only accepts 43-char base64url path tokens', () => {
    expect(extractPayToken(`/pay/${TOKEN}`)).toBe(TOKEN);
    expect(extractPayToken(`/pay/${TOKEN}/`)).toBe(TOKEN);
    expect(extractPayToken('/pay/abc')).toBeNull();
    expect(extractPayToken(`/pay/${TOKEN}/x`)).toBeNull();
  });
  it('isStripeCheckoutUrl is strict', () => {
    expect(isStripeCheckoutUrl('https://checkout.stripe.com/c/pay/cs_1#frag')).toBe(true);
    expect(isStripeCheckoutUrl('https://checkout.stripe.com:444/c')).toBe(false);
    expect(isStripeCheckoutUrl('https://billing.stripe.com/c')).toBe(false);
    expect(isStripeCheckoutUrl(null)).toBe(false);
  });
});

describe('pay routing', () => {
  it('/pay/<token> maps to the pay page and the URL is never rewritten (token kept)', () => {
    const { getPageFromPath, updateUrlForPage } = jest.requireActual('../../utils/routing');
    expect(getPageFromPath(`/pay/${TOKEN}`)).toBe('pay');
    open('?paid=1');
    updateUrlForPage('pay');
    expect(window.location.pathname).toBe(`/pay/${TOKEN}`);
    expect(window.location.search).toBe('?paid=1');
  });
});
