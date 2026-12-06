/**
 * SessionWarning + InvoicePaymentModal follow the theme: dark counterparts on every
 * surface/button, and Stripe Elements gets the 'night' appearance in dark mode.
 * Only transport (apiService) and the Stripe SDK edge are mocked.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockElementsOptions: any[] = [];
let mockIsDark = true;

jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  apiService: { post: jest.fn().mockResolvedValue({ success: true, clientSecret: 'cs_test' }) },
  default: { post: jest.fn() },
}));
jest.mock('@stripe/stripe-js', () => ({ loadStripe: jest.fn(() => Promise.resolve(null)) }));
jest.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ options, children }: any) => {
    mockElementsOptions.push(options);
    return <div>{children}</div>;
  },
  PaymentElement: () => <div />,
  useStripe: () => null,
  useElements: () => null,
}));
jest.mock('../../../contexts/ClientLanguageContext', () => ({
  useClientLanguage: () => ({ t: (_k: string, _v?: unknown, f?: string) => f ?? _k }),
}));
jest.mock('../../../contexts/ClientThemeContext', () => ({
  useClientTheme: () => ({ isDarkMode: mockIsDark }),
}));

import SessionWarning from '../../../components/common/SessionWarning';
import { InvoicePaymentModal } from '../../../components/client/InvoicePaymentModal';

const needsDarkPair = (el: Element) => {
  const c = el.className;
  return !/(^|\s)(bg-white|text-gray-[6-9]00)(\s|$)/.test(c) || /dark:/.test(c);
};

describe('SessionWarning dark mode', () => {
  it('panel and buttons carry dark counterparts', () => {
    render(<SessionWarning isVisible timeLeft={60} onExtend={() => {}} onLogout={() => {}} />);
    const panel = screen.getByText('Session Expiring Soon').closest('div.bg-white')!;
    expect(panel.className).toMatch(/dark:bg-gray-800/);
    screen.getAllByRole('button').forEach((b) => expect(needsDarkPair(b)).toBe(true));
  });
});

describe('InvoicePaymentModal dark mode', () => {
  const invoice = { id: 'i1', invoice_number: 'INV-1', total_amount: '10.00', payment_status: 'unpaid', due_date: '', issue_date: '' };

  it.each([[true, 'night'], [false, 'stripe']])('isDarkMode=%s uses Stripe theme %s', async (dark, theme) => {
    mockIsDark = dark as boolean;
    mockElementsOptions.length = 0;
    const { container } = render(<InvoicePaymentModal invoice={invoice} onClose={() => {}} onPaymentSuccess={() => {}} />);
    await waitFor(() => expect(mockElementsOptions.length).toBeGreaterThan(0));
    expect(mockElementsOptions[mockElementsOptions.length - 1].appearance.theme).toBe(theme);
    expect(container.querySelector('div.bg-white')!.className).toMatch(/dark:bg-gray-800/);
    screen.getAllByRole('button').forEach((b) => expect(needsDarkPair(b)).toBe(true));
  });
});
