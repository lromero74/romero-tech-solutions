/**
 * Shared invoice display pieces: Bill To name, booking estimate label, manual-time
 * flagging (snapshot flag OR live start instant) and the footnotes.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import {
  InvoiceBillToName,
  BookingEstimateHeading,
  BookingEstimateNote,
  ManualBadge,
  isManualSession,
  anySessionManual,
  InvoiceSessionsFootnote,
  InvoiceRateTierFootnote
} from '../../../components/shared/FirstEngagementInvoiceParts';

describe('InvoiceBillToName', () => {
  it('business: business name then the requester name', () => {
    render(<InvoiceBillToName invoice={{ business_name: 'Acme', is_individual: false, client_name: 'Ann Lee' }} />);
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('Ann Lee')).toBeInTheDocument();
  });
  it('individual: the person, never the synthetic business name', () => {
    render(<InvoiceBillToName invoice={{ business_name: 'Individual: a@b.c', is_individual: true, client_name: 'Ann Lee' }} />);
    expect(screen.getByText('Ann Lee')).toBeInTheDocument();
    expect(screen.queryByText(/Individual:/)).toBeNull();
  });
  it('individual with no name renders nothing (no synthetic name, no email)', () => {
    const { container } = render(<InvoiceBillToName invoice={{ business_name: 'Individual: a@b.c', is_individual: true, client_name: null }} />);
    expect(container).toBeEmptyDOMElement();
  });
  it('business without a requester name shows only the business', () => {
    render(<InvoiceBillToName invoice={{ business_name: 'Acme', client_name: '' }} />);
    expect(screen.getByText('Acme')).toBeInTheDocument();
  });
});

describe('booking estimate wording', () => {
  it('label derives the slot length from the snapshot, not a literal', () => {
    const { rerender } = render(<BookingEstimateHeading estimate={{ durationHours: 2 }} />);
    expect(screen.getByText('Booking estimate (2h slot)')).toBeInTheDocument();
    rerender(<BookingEstimateHeading estimate={{ durationHours: 1.5 }} />);
    expect(screen.getByText('Booking estimate (1.5h slot)')).toBeInTheDocument();
    rerender(<BookingEstimateHeading estimate={{}} />);
    expect(screen.getByText('Booking estimate')).toBeInTheDocument();
    expect(screen.queryByText(/Original Cost Estimate/)).toBeNull();
  });
  it('note explains the estimate vs actual time', () => {
    render(<BookingEstimateNote />);
    expect(screen.getByText('Estimate for the booked time slot; your invoice is based on the time actually worked.')).toBeInTheDocument();
  });
});

describe('manual session flagging', () => {
  const start = '2026-12-07T02:00:00.000Z';
  it('matches by snapshot flag or by live start instant (epoch ms)', () => {
    expect(isManualSession({ startTime: start, isManual: true }, [])).toBe(true);
    expect(isManualSession({ startTime: '2026-12-07T02:00:00Z' }, [start])).toBe(true);
    expect(isManualSession({ startTime: start }, ['2026-12-07T03:00:00.000Z'])).toBe(false);
    expect(isManualSession({ startTime: start }, undefined)).toBe(false);
    expect(anySessionManual([{ startTime: start }], [start])).toBe(true);
    expect(anySessionManual([{ startTime: start }], [])).toBe(false);
    expect(anySessionManual(undefined, [start])).toBe(false);
  });
  it('badge text', () => {
    render(<ManualBadge />);
    expect(screen.getByText('Manually entered')).toBeInTheDocument();
  });
  it('footnote: actual wording only when nothing is manual; audience wording otherwise', () => {
    const { rerender } = render(<InvoiceSessionsFootnote anyManual={false} audience="client" />);
    expect(screen.getByText(/All start\/pause\/resume times are actual/)).toBeInTheDocument();
    rerender(<InvoiceSessionsFootnote anyManual audience="client" />);
    expect(screen.getByText('Includes time entered manually by your technician after the visit.')).toBeInTheDocument();
    expect(screen.queryByText(/are actual/)).toBeNull();
    rerender(<InvoiceSessionsFootnote anyManual audience="admin" />);
    expect(screen.getByText('Includes manually entered time (see audit trail).')).toBeInTheDocument();
  });
});

describe('InvoiceRateTierFootnote', () => {
  it('flat first hour wording', () => {
    render(<InvoiceRateTierFootnote breakdown={{ firstEngagement: { applied: true }, firstHourCharge: 50 }} />);
    expect(screen.getByText('* Time is rounded up to the nearest 15 minutes (1-hour minimum). The first hour of a first engagement is a flat price.')).toBeInTheDocument();
  });
  it('unchanged otherwise', () => {
    render(<InvoiceRateTierFootnote breakdown={null} />);
    expect(screen.getByText('* Final end time rounded up to nearest 15 minutes. Exact hours billed per tier.')).toBeInTheDocument();
  });
});
