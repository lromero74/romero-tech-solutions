import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import EngagementEstimateSummary from '../../../components/client/EngagementEstimateSummary';

const t = (_k: string, _p?: any, fallback?: string) => fallback || _k;

const estimate = {
  baseRate: 75, rateCategoryName: 'Standard', durationHours: 0.5, total: 75, subtotal: 75, listTotal: 75,
  billableMinutes: 60, billableHours: 1, firstHourCharge: 0,
  breakdown: [{ tierName: 'Standard', multiplier: 1, hours: 1, cost: 75 }],
  firstEngagement: { applied: false, firstHourPrice: 0, laterHourRate: null, listTotal: 75, savings: 0 }
};

describe('EngagementEstimateSummary', () => {
  it('not first engagement: tier lines, billed time (1 hr minimum), total', () => {
    render(<EngagementEstimateSummary estimate={estimate} t={t} />);
    expect(screen.getByText('Billed: 1 hr (1 hr minimum, 15-min increments)')).toBeInTheDocument();
    expect(screen.getByText('1h Standard @ 1x = $75.00')).toBeInTheDocument();
    expect(screen.getByText('Total: $75.00')).toBeInTheDocument();
    expect(screen.queryByText(/first hour/i)).toBeNull();
  });

  it('first engagement paid $50, 2.5 billable hours: priced line, later hours at base rate, total adds up', () => {
    render(
      <EngagementEstimateSummary
        t={t}
        estimate={{
          ...estimate, total: 162.5, billableMinutes: 150, billableHours: 2.5, firstHourCharge: 50, listTotal: 187.5, subtotal: 187.5,
          breakdown: [{ tierName: 'Standard', multiplier: 1, hours: 2.5, cost: 187.5 }],
          firstEngagement: { applied: true, firstHourPrice: 50, laterHourRate: 75, listTotal: 187.5, savings: 25 },
          firstHourDiscount: 25
        }}
      />
    );
    expect(screen.getByText('Billed: 2.5 hr (1 hr minimum, 15-min increments)')).toBeInTheDocument();
    expect(screen.getByText('First hour of your first engagement: $50')).toBeInTheDocument();
    expect(screen.getByText('Remaining 1.5h at base rate ($75/hr) = $112.50')).toBeInTheDocument();
    expect(screen.getByText('Total: $162.50')).toBeInTheDocument();
    // list-price lines don't add up to the total, so they are hidden; no discount wording
    expect(screen.queryByText(/@ 1x/)).toBeNull();
    expect(screen.queryByText(/comp|discount|waived/i)).toBeNull();
  });

  it('formats cents ($49.50) and says "First hour free" for price 0', () => {
    const { rerender } = render(
      <EngagementEstimateSummary t={t} estimate={{ ...estimate, total: 49.5, firstHourCharge: 49.5,
        firstEngagement: { applied: true, firstHourPrice: 49.5, laterHourRate: 75, listTotal: 75, savings: 25.5 } }} />
    );
    expect(screen.getByText('First hour of your first engagement: $49.50')).toBeInTheDocument();
    rerender(
      <EngagementEstimateSummary t={t} estimate={{ ...estimate, total: 0, firstHourCharge: 0,
        firstEngagement: { applied: true, firstHourPrice: 0, laterHourRate: 75, listTotal: 75, savings: 75 } }} />
    );
    expect(screen.getByText('First hour free')).toBeInTheDocument();
    expect(screen.queryByText(/your first engagement: \$/)).toBeNull();
  });

  it('loading and error states, never a price', () => {
    const { rerender } = render(<EngagementEstimateSummary estimate={null} loading t={t} />);
    expect(screen.getByText('Calculating price...')).toBeInTheDocument();
    expect(screen.queryByText(/Total/)).toBeNull();
    rerender(<EngagementEstimateSummary estimate={null} error t={t} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not calculate the price');
  });

  it('OLD estimate shape (firstHourDiscount only) still renders the legacy comp lines', () => {
    render(
      <EngagementEstimateSummary t={t}
        estimate={{ total: 75, subtotal: 150, firstHourDiscount: 75,
          breakdown: [{ tierName: 'Standard', multiplier: 1, hours: 2, cost: 150 }],
          firstHourCompBreakdown: [{ tierName: 'Standard', multiplier: 1, hours: 1, discount: 75 }] }} />
    );
    expect(screen.getByText('First Hour Comp (New Client):')).toBeInTheDocument();
  });
});
