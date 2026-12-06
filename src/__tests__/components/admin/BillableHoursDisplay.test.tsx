/**
 * First-engagement flat first hour: billable hours must read as the FULL billed
 * quantity (flat hour + tier hours), never a bare 0.00 when the flat price covers it.
 */
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: () => false }),
}));
jest.mock('../../../services/adminService', () => ({
  adminService: { getServiceRequestTimeBreakdown: jest.fn(), getServiceRequestTimeEntries: jest.fn().mockResolvedValue({ entries: [] }) },
}));

import { adminService } from '../../../services/adminService';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import CompleteRequestModal from '../../../components/admin/AdminServiceRequests_Modals/CompleteRequestModal';
import InvoiceViewerModal from '../../../components/admin/AdminServiceRequests_Modals/InvoiceViewerModal';
import ServiceRequestDetailModal from '../../../components/admin/AdminServiceRequests_Modals/ServiceRequestDetailModal';
import { getInvoiceTotalBillableHours } from '../../../components/shared/FirstEngagementInvoiceParts';

const getBd = adminService.getServiceRequestTimeBreakdown as jest.Mock;

const base = {
  isFirstServiceRequest: true, premiumBillableHours: 0, emergencyBillableHours: 0,
  baseRate: 150, standardRate: 150, premiumRate: 225, emergencyRate: 300,
  standardCost: 0, premiumCost: 0, emergencyCost: 0, pricingOverride: null,
};
const ONE_HOUR = { ...base, firstHourCharge: 50, waivedHours: '1.00', totalMinutes: 60, totalBillableHours: 0, standardBillableHours: 0, totalCost: 50 };
const TWO_HOUR = { ...base, firstHourCharge: 50, waivedHours: '1.00', totalMinutes: 120, totalBillableHours: 1, standardBillableHours: 1, standardCost: 150, totalCost: 200 };
const NO_OFFER = { ...base, isFirstServiceRequest: false, firstHourCharge: 0, waivedHours: '0.00', totalMinutes: 90, totalBillableHours: 1.5, standardBillableHours: 1.5, standardCost: 225, totalCost: 225 };

const renderComplete = (tb: any) => render(
  <ThemeProvider>
    <CompleteRequestModal
      show selectedRequest={{ id: 'sr1', request_number: 'SR-1' } as any}
      closureReasons={[{ id: 'c1', reason: 'Complete', description: '', requires_follow_up: false, is_active: true }]}
      selectedClosureReasonId="c1" resolutionSummary="done" actualDurationMinutes="60" equipmentUsed=""
      timeBreakdown={tb} actionLoading={false} actionError={null}
      onClosureReasonIdChange={jest.fn()} onResolutionSummaryChange={jest.fn()} onActualDurationChange={jest.fn()}
      onEquipmentUsedChange={jest.fn()} onComplete={jest.fn()} onClose={jest.fn()} formatDuration={(m) => `${m}m`}
    />
  </ThemeProvider>
);

describe('CompleteRequestModal billable hours with flat first hour', () => {
  it('1h recorded + offer: Billable time 1.00 hours, note shown, no 0.00 billable total', () => {
    renderComplete(ONE_HOUR);
    const row = screen.getByText('Billable time:').parentElement as HTMLElement;
    expect(within(row).getByText('1.00 hours')).toBeInTheDocument();
    expect(screen.getByText('The first hour is covered by the flat price above.')).toBeInTheDocument();
    expect(screen.getByText('Billable hours by rate tier (after the first hour):')).toBeInTheDocument();
    const total = screen.getByText('Total Billable:').parentElement as HTMLElement;
    expect(within(total).getByText('1.00 hours')).toBeInTheDocument();
    expect(total).toHaveTextContent('first hour flat + 0.00 hrs at tier rates');
    expect(screen.queryByText('0.00 hours')).toBeNull();
  });
  it('works without totalMinutes (list payload) by deriving from tier + flat hours', () => {
    const { totalMinutes: _t, ...noMinutes } = ONE_HOUR;
    renderComplete(noMinutes);
    const row = screen.getByText('Billable time:').parentElement as HTMLElement;
    expect(within(row).getByText('1.00 hours')).toBeInTheDocument();
  });
  it('2h recorded + offer: total 2.00 with 1.00 hrs at tier rates', () => {
    renderComplete(TWO_HOUR);
    const total = screen.getByText('Total Billable:').parentElement as HTMLElement;
    expect(within(total).getByText('2.00 hours')).toBeInTheDocument();
    expect(total).toHaveTextContent('first hour flat + 1.00 hrs at tier rates');
    expect(screen.getByText('Total time tracked:').parentElement).toHaveTextContent('2.00 hours');
  });
  it('no offer: labels and numbers unchanged', () => {
    renderComplete(NO_OFFER);
    expect(screen.getByText('Billable Hours by Rate Tier:')).toBeInTheDocument();
    expect(screen.queryByText(/covered by the flat price/)).toBeNull();
    expect(screen.queryByText(/first hour flat/)).toBeNull();
    expect(screen.getByText('Billable time:').parentElement).toHaveTextContent('1.50 hours');
    expect(screen.getByText('Total time tracked:').parentElement).toHaveTextContent('1.50 hours');
    expect(screen.getByText('Total Billable:').parentElement).toHaveTextContent('1.50 hours');
  });
});

describe('Override payloads drive the displayed prices and totals', () => {
  const OV = (first: number, later: number | null) => ({
    ...base, isFirstServiceRequest: false, waivedHours: '1.00', firstHourCharge: first, totalMinutes: 150,
    totalBillableHours: 1.5, standardBillableHours: 1.5, standardRate: later ?? 150, standardCost: 1.5 * (later ?? 150),
    totalCost: first + 1.5 * (later ?? 150),
    pricingOverride: { firstHourPrice: first, laterHourRate: later, reason: 'site visit', setByName: 'Boss', setAt: '2026-12-05T10:00:00Z' },
  });
  it('first hour $0 + later $175: price overridden line, later rate, total 2.50 hours', () => {
    renderComplete(OV(0, 175));
    expect(screen.getByText('First hour (price overridden):').parentElement).toHaveTextContent('$0.00');
    expect(screen.getByText('Standard (1.50 hrs × $175.00)')).toBeInTheDocument();
    expect(screen.getByText('Total Billable:').parentElement).toHaveTextContent('2.50 hours');
    expect(screen.getByText('Total Billable:').parentElement).toHaveTextContent('first hour flat + 1.50 hrs');
  });
  it('first hour $25 + later $120: shows $25.00, $120.00 and totals from data', () => {
    renderComplete(OV(25, 120));
    expect(screen.getByText('First hour (price overridden):').parentElement).toHaveTextContent('$25.00');
    expect(screen.getByText('Standard (1.50 hrs × $120.00)')).toBeInTheDocument();
    expect(screen.getByText('Billable time:').parentElement).toHaveTextContent('2.50 hours');
    expect(screen.getByText('$205.00')).toBeInTheDocument();
  });
});

describe('Estimated Cost card text', () => {
  const renderDetail = () => render(
    <ThemeProvider>
      <ServiceRequestDetailModal
        {...({
          selectedRequest: { id: 'sr1', request_number: 'SR-1', title: 'T', description: 'D', created_at: '2026-12-01T10:00:00Z', status: 'Acknowledged', technician_name: 'Tech', cost: { baseRate: 150, durationHours: 1, total: 150, billableHours: 1, breakdown: [] }, invoice_id: null, hasRecordedTime: true },
          requestFiles: [], loadingFiles: false, requestNotes: [], loadingNotes: false, newNoteText: '', submittingNote: false,
          editingTitle: false, editingDescription: false, editedTitle: '', editedDescription: '', savingEdit: false,
          renamingFileId: null, newFileName: '', deletingFileId: null, uploadingFiles: false, fileUploads: [],
          newlyUploadedFileIds: [], actionError: null, actionLoading: false, otherViewers: [], apiBaseUrl: '',
          canViewCosts: true, canCompleteRequest: true, isDark: false, userTimeFormatPreference: '12h', newlyReceivedNoteId: null,
          formatFullAddress: () => '', getMapUrl: () => '', formatPhone: (p: any) => p || '',
          formatDate: (d: any) => String(d), formatTime: (d: any) => String(d), formatDateTime: (d: any) => String(d),
          getStatusIcon: () => <span />,
          ...Object.fromEntries(['onClose','onNewNoteChange','onSubmitNote','onStartEditTitle','onStartEditDescription','onCancelEditTitle','onCancelEditDescription','onEditedTitleChange','onEditedDescriptionChange','onSaveTitle','onSaveDescription','onStartRenameFile','onCancelRenameFile','onSaveFileName','onDeleteFile','onFileNameChange','onUploadFiles','onTimeTracking','onShowCompleteModal','onShowStatusModal','onAcknowledge','onShowAssignModal','onReschedule'].map(k => [k, jest.fn()])),
        } as any)}
      />
    </ThemeProvider>
  );
  it('flat first hour: "(1.00h billed, $50.00 first-hour price)"', async () => {
    getBd.mockResolvedValue({ ...ONE_HOUR, firstEngagement: { applied: true, firstHourPrice: 50 }, override: null });
    renderDetail();
    expect(await screen.findByText('(1.00h billed, $50.00 first-hour price)')).toBeInTheDocument();
  });
  it('override first hour $25: price comes from the payload, not a literal', async () => {
    getBd.mockResolvedValue({ ...ONE_HOUR, firstHourCharge: 25, totalMinutes: 150, totalBillableHours: 1.5, totalCost: 205, firstEngagement: null, override: { applied: true, firstHourPrice: 25, laterHourRate: 120 } });
    renderDetail();
    expect(await screen.findByText('(2.50h billed, $25.00 first-hour price)')).toBeInTheDocument();
  });
  it('no flat hour: "(1.50h billed)"', async () => {
    getBd.mockResolvedValue({ ...NO_OFFER, firstEngagement: null, override: null });
    renderDetail();
    expect(await screen.findByText('(1.50h billed)')).toBeInTheDocument();
  });
});

describe('Invoice views with flat first hour snapshot', () => {
  const invoice = {
    id: 'i1', payment_status: 'unpaid', status: 'pending', invoice_number: 'INV-1', standard_hours: 0, premium_hours: 0, emergency_hours: 0, waived_hours: 1, is_first_service_request: true,
    subtotal: 50, tax_rate: 0, tax_amount: 0, total_amount: 50, standard_rate: 150, premium_rate: 225, emergency_rate: 300,
    standard_cost: 0, premium_cost: 0, emergency_cost: 0,
  };
  const breakdown = { billableMinutes: 60, firstHourCharge: 50, firstEngagement: { applied: true, firstHourPrice: 50 } };

  it('helper: 1.00 from billableMinutes; falls back to tiers+flat hour; plain sum without offer', () => {
    expect(getInvoiceTotalBillableHours(invoice, breakdown)).toBe(1);
    expect(getInvoiceTotalBillableHours(invoice, { firstHourCharge: 50, firstEngagement: { applied: true } })).toBe(1);
    expect(getInvoiceTotalBillableHours({ ...invoice, standard_hours: '1.5', waived_hours: 0 }, null)).toBe(1.5);
  });
  it('InvoiceViewerModal shows Total billable 1.00 hours and the flat first-hour line', () => {
    render(
      <ThemeProvider>
        <InvoiceViewerModal
          show selectedInvoiceId="i1" loadingInvoice={false} formatDate={(d) => String(d)} onClose={jest.fn()}
          invoiceData={{ invoice: invoice as any, companyInfo: {} as any, actualHoursBreakdown: breakdown }}
        />
      </ThemeProvider>
    );
    expect(screen.getByText('Total billable hours:').parentElement).toHaveTextContent('1.00 hours');
    expect(screen.getAllByText('First hour of your first engagement').length).toBeGreaterThan(0);
    expect(screen.queryByText('0.00 hours')).toBeNull();
  });
});
