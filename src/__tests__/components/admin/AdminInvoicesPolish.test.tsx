/**
 * v1.115.5 invoice polish in the admin invoice list/viewer: total counter falls back
 * to the cached list length, Bill To shows the person, manual sessions are flagged,
 * booking-estimate wording and flat-first-hour footnote.
 */
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../contexts/PermissionContext', () => ({
  usePermissionContext: () => ({ hasPermission: () => true, loading: false }),
}));
jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  default: { get: jest.fn(), patch: jest.fn() },
}));

import apiService from '../../../services/apiService';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import AdminInvoices from '../../../components/admin/AdminInvoices';

const get = apiService.get as jest.Mock;

const SUMMARY = {
  id: 'inv1', invoice_number: 'INV-20261206-0001', issue_date: '2026-12-06', due_date: '2027-01-05',
  payment_date: null, payment_status: 'pending', total_amount: 50, is_first_service_request: true,
  business_name: 'Individual: a@b.c', request_number: 'SR-1', service_title: 'Fix wifi'
};

const DETAIL = {
  invoice: {
    ...SUMMARY, is_individual: true, client_name: 'Ann Lee', service_type: null,
    primary_contact_name: 'Ann Lee', standard_hours: 0, premium_hours: 0, emergency_hours: 0,
    standard_rate: 0, premium_rate: 0, emergency_rate: 0, standard_cost: 0, premium_cost: 0, emergency_cost: 0,
    subtotal: 50, tax_rate: 0, tax_amount: 0, waived_hours: 0, street_address: '1 Main', city: 'Tampa', state: 'FL', zip_code: '33601'
  },
  companyInfo: { company_name: 'RTS' },
  manualEntryStarts: ['2026-12-07T02:00:00.000Z'],
  costEstimate: { total: 100, baseRate: 50, durationHours: 3, breakdown: [] },
  actualHoursBreakdown: {
    firstHourCharge: 50, firstEngagement: { applied: true, firstHourPrice: 50 }, billableMinutes: 60,
    timeEntries: [{ startTime: '2026-12-07T02:00:00.000Z', endTime: '2026-12-07T03:00:00.000Z' }],
    standard: { actualHours: '1.00' }, premium: { actualHours: '0.00' }, emergency: { actualHours: '0.00' }
  }
};

const renderIt = () => render(
  <ThemeProvider>
    <AdminInvoices invoices={[SUMMARY as any]} refreshInvoices={jest.fn().mockResolvedValue(undefined)} />
  </ThemeProvider>
);

describe('AdminInvoices polish', () => {
  beforeEach(() => get.mockReset());

  it('total counter uses the cached list length when pagination.total is 0', () => {
    renderIt();
    expect(screen.getByText(/1 total invoices/)).toBeInTheDocument();
    expect(screen.queryByText(/^0 total invoices/)).toBeNull();
  });

  it('viewer: person name, no N/A, manual badge + footnote, booking estimate label, flat footnote', async () => {
    get.mockResolvedValue({ success: true, data: DETAIL });
    renderIt();
    fireEvent.click(screen.getByText('INV-20261206-0001'));
    await waitFor(() => expect(screen.getAllByText('Ann Lee').length).toBeGreaterThan(0));
    expect(screen.queryByText(/Individual: a@b.c/, { selector: 'p' })).toBeNull();
    expect(screen.queryByText('N/A')).toBeNull();
    expect(screen.getByText('Manually entered')).toBeInTheDocument();
    expect(screen.getByText('Includes manually entered time (see audit trail).')).toBeInTheDocument();
    expect(screen.queryByText(/are actual/)).toBeNull();
    expect(screen.getByText('Booking estimate (3h slot)')).toBeInTheDocument();
    expect(screen.queryByText(/Original Cost Estimate/)).toBeNull();
    expect(screen.getByText(/The first hour of a first engagement is a flat price/)).toBeInTheDocument();
  });

  it('viewer: legacy invoice without the snapshot flag is flagged from live manualEntryStarts only', async () => {
    get.mockResolvedValue({ success: true, data: { ...DETAIL, manualEntryStarts: [] } });
    renderIt();
    fireEvent.click(screen.getByText('INV-20261206-0001'));
    await waitFor(() => expect(screen.getAllByText('Ann Lee').length).toBeGreaterThan(0));
    expect(screen.queryByText('Manually entered')).toBeNull();
    expect(screen.getByText(/All start\/pause\/resume times are actual/)).toBeInTheDocument();
  });
});
