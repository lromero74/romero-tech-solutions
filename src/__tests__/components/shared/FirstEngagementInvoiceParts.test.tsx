/**
 * Invoice display: new first-engagement invoices show a priced first-hour line;
 * stored OLD invoices (waived_hours / firstHourDiscount) render exactly as before.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import {
  FirstEngagementEstimateLines,
  FirstEngagementHoursNote,
  FirstEngagementTableRow
} from '../../../components/shared/FirstEngagementInvoiceParts';

describe('FirstEngagementEstimateLines', () => {
  it('new model, paid: priced line + remaining hours, no discount wording', () => {
    render(
      <FirstEngagementEstimateLines
        isDark={false}
        estimate={{
          total: 162.5, billableHours: 2.5, firstHourCharge: 50,
          firstHourDiscount: 25, // engine still reports savings; must NOT be shown as a discount
          firstEngagement: { applied: true, firstHourPrice: 50, laterHourRate: 75, listTotal: 187.5, savings: 25 }
        }}
      />
    );
    expect(screen.getByText('First hour of your first engagement: $50')).toBeInTheDocument();
    expect(screen.getByText('Remaining 1.5h = $112.50')).toBeInTheDocument();
    expect(screen.queryByText(/comp|discount|waived/i)).toBeNull();
  });

  it('new model, price 0: free wording', () => {
    render(
      <FirstEngagementEstimateLines
        isDark
        estimate={{ total: 75, billableHours: 2, firstHourCharge: 0,
          firstEngagement: { applied: true, firstHourPrice: 0, laterHourRate: 75, listTotal: 150, savings: 75 } }}
      />
    );
    expect(screen.getByText('First hour free')).toBeInTheDocument();
  });

  it('OLD stored estimate renders the legacy comp block exactly as before', () => {
    render(
      <FirstEngagementEstimateLines
        isDark={false}
        estimate={{
          total: 75, subtotal: 150, firstHourDiscount: 75,
          firstHourCompBreakdown: [{ tierName: 'Standard', multiplier: 1, hours: 1, discount: 75 }]
        }}
      />
    );
    expect(screen.getByText('Subtotal: $150.00')).toBeInTheDocument();
    expect(screen.getByText('🎁 First Hour Comp (New Client):')).toBeInTheDocument();
    expect(screen.getByText(/1h Standard @ 1x = -\$75\.00/)).toBeInTheDocument();
  });

  it('renders nothing for a plain estimate', () => {
    const { container } = render(<FirstEngagementEstimateLines isDark={false} estimate={{ total: 150 }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('FirstEngagementHoursNote', () => {
  it('paid first hour replaces the waived note', () => {
    render(<FirstEngagementHoursNote firstHourCharge={50} isFirstServiceRequest waivedHours={1} isDark={false} />);
    expect(screen.getByText('First hour of your first engagement: $50')).toBeInTheDocument();
    expect(screen.queryByText(/Waived/)).toBeNull();
  });
  it('OLD invoice (no charge, waived_hours>0) shows the waived note as before', () => {
    render(<FirstEngagementHoursNote firstHourCharge={0} isFirstServiceRequest waivedHours="1.00" isDark={false} />);
    expect(screen.getByText('First Service Request Discount:')).toBeInTheDocument();
    expect(screen.getByText('New Client Assessment - Waived: 1.00 hours')).toBeInTheDocument();
  });
  it('nothing for non-first invoices', () => {
    const { container } = render(<FirstEngagementHoursNote firstHourCharge={0} isFirstServiceRequest={false} waivedHours={0} isDark />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('FirstEngagementTableRow', () => {
  it('adds a priced row so lines add up to the subtotal', () => {
    render(<table><tbody><FirstEngagementTableRow firstHourCharge={50} isDark={false} /></tbody></table>);
    expect(screen.getByText('First hour of your first engagement')).toBeInTheDocument();
    expect(screen.getByText('$50.00')).toBeInTheDocument();
  });
  it('no row for old/free invoices', () => {
    const { container } = render(<table><tbody><FirstEngagementTableRow firstHourCharge={0} isDark={false} /></tbody></table>);
    expect(container.querySelector('tr')).toBeNull();
  });
});

describe('pricing override invoice display', () => {
  it('free first hour: neutral wording, no internal reason for clients', () => {
    render(<FirstEngagementHoursNote firstHourCharge={0} isFirstServiceRequest={false} waivedHours={1} isDark={false} pricingAdjusted />);
    expect(screen.getByText('First hour: free')).toBeInTheDocument();
    expect(screen.getByText('Pricing adjusted')).toBeInTheDocument();
    expect(screen.queryByText(/first engagement/i)).toBeNull();
  });
  it('paid first hour, admin sees the reason as text', () => {
    render(<FirstEngagementHoursNote firstHourCharge={40} isFirstServiceRequest={false} waivedHours={1} isDark pricingAdjusted adjustedReason="<b>x</b> negotiated" />);
    expect(screen.getByText('First hour: $40')).toBeInTheDocument();
    expect(screen.getByText('Pricing adjusted - <b>x</b> negotiated')).toBeInTheDocument();
  });
  it('table row renders for a free adjusted hour; absent otherwise', () => {
    const { container, rerender } = render(<table><tbody><FirstEngagementTableRow firstHourCharge={0} isDark={false} pricingAdjusted /></tbody></table>);
    expect(screen.getByText('First hour (pricing adjusted)')).toBeInTheDocument();
    expect(screen.getByText('Free')).toBeInTheDocument();
    rerender(<table><tbody><FirstEngagementTableRow firstHourCharge={0} isDark={false} /></tbody></table>);
    expect(container.querySelector('tr')).toBeNull();
  });
  it('without override an old paid first hour still renders unchanged', () => {
    render(<FirstEngagementHoursNote firstHourCharge={50} isFirstServiceRequest waivedHours={1} isDark={false} />);
    expect(screen.getByText('First hour of your first engagement: $50')).toBeInTheDocument();
  });
});
