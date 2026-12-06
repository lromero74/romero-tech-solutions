import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));
jest.mock('../../../services/adminService', () => ({
  adminService: {
    getServiceRequestTimeBreakdown: jest.fn(),
    setServiceRequestPricingOverride: jest.fn(),
  },
}));

import { adminService } from '../../../services/adminService';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import ServiceRequestDetailModal from '../../../components/admin/AdminServiceRequests_Modals/ServiceRequestDetailModal';

const getBd = adminService.getServiceRequestTimeBreakdown as jest.Mock;
const setOv = adminService.setServiceRequestPricingOverride as jest.Mock;
const PERM = 'override.service_request_pricing.enable';

const COST = {
  baseRate: 150, durationHours: 2, total: 200, billableHours: 2, firstHourCharge: 50,
  firstEngagement: { applied: true, firstHourPrice: 50, laterHourRate: 150, listTotal: 375, savings: 175 },
  breakdown: [{ tierName: 'Premium', multiplier: 1.5, hours: 2, cost: 450 }],
};
const OVERRIDDEN_COST = {
  ...COST, total: 150, firstHourCharge: 0,
  firstEngagement: { applied: true, firstHourPrice: 0, laterHourRate: 150, listTotal: 375, savings: 225 },
  override: { applied: true, firstHourPrice: 0, laterHourRate: 150 },
};

const noop = jest.fn();
const renderModal = (extra: Record<string, unknown> = {}, request: Record<string, unknown> = {}) => render(
  <ThemeProvider>
    <ServiceRequestDetailModal
      {...({
        selectedRequest: { id: 'sr1', request_number: 'SR-1', title: 'T', description: 'D', created_at: '2026-12-01T10:00:00Z', status: 'Scheduled', cost: COST, invoice_id: null, ...request },
        requestFiles: [], loadingFiles: false, requestNotes: [], loadingNotes: false, newNoteText: '', submittingNote: false,
        editingTitle: false, editingDescription: false, editedTitle: '', editedDescription: '', savingEdit: false,
        renamingFileId: null, newFileName: '', deletingFileId: null, uploadingFiles: false, fileUploads: [],
        newlyUploadedFileIds: [], actionError: null, actionLoading: false, otherViewers: [], apiBaseUrl: '',
        canViewCosts: false, canCompleteRequest: false, isDark: false, userTimeFormatPreference: '12h',
        newlyReceivedNoteId: null,
        formatFullAddress: () => '', getMapUrl: () => '', formatPhone: (p: any) => p || '',
        formatDate: (d: any) => String(d), formatTime: (d: any) => String(d), formatDateTime: (d: any) => String(d),
        getStatusIcon: () => <span />,
        onClose: noop, onNewNoteChange: noop, onSubmitNote: noop, onStartEditTitle: noop, onStartEditDescription: noop,
        onCancelEditTitle: noop, onCancelEditDescription: noop, onEditedTitleChange: noop, onEditedDescriptionChange: noop,
        onSaveTitle: noop, onSaveDescription: noop, onStartRenameFile: noop, onCancelRenameFile: noop, onSaveFileName: noop,
        onDeleteFile: noop, onFileNameChange: noop, onUploadFiles: noop, onTimeTracking: noop, onShowCompleteModal: noop,
        onShowStatusModal: noop, onAcknowledge: noop, onShowAssignModal: noop, onReschedule: noop,
        ...extra,
      } as any)}
    />
  </ThemeProvider>
);

beforeEach(() => { jest.clearAllMocks(); mockPerms = {}; getBd.mockResolvedValue({ pricingOverride: null }); });

describe('Service request detail: Estimated Cost card + pricing override', () => {
  it('shows the card (with total + panel) for an override-only technician', async () => {
    mockPerms[PERM] = true;
    renderModal({ canViewCosts: false, canOverridePricing: true });
    expect(screen.getByText('Estimated Cost')).toBeInTheDocument();
    expect(screen.getByText('Total*: $200.00')).toBeInTheDocument();
    expect(await screen.findByTestId('pricing-override-panel')).toBeInTheDocument();
  });

  it('hides the card without cost or override permission, and the panel without the override permission', () => {
    const { unmount } = renderModal({ canViewCosts: false, canOverridePricing: false });
    expect(screen.queryByText('Estimated Cost')).toBeNull();
    unmount();
    renderModal({ canViewCosts: true, canOverridePricing: false });
    expect(screen.getByText('Estimated Cost')).toBeInTheDocument();
    expect(screen.queryByTestId('pricing-override-panel')).toBeNull();
    expect(getBd).not.toHaveBeenCalled();
  });

  it('apply sends the body and triggers the parent reload (ignoring the PUT payload)', async () => {
    mockPerms[PERM] = true;
    const reload = jest.fn();
    setOv.mockResolvedValue({ totalCost: 0 });
    renderModal({ canOverridePricing: true, onPricingChanged: reload });
    await screen.findByTestId('pricing-override-panel');
    fireEvent.change(screen.getByLabelText(/First hour price/), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/Rate for later hours/), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'goodwill' } });
    fireEvent.click(screen.getByText('Apply override'));
    await waitFor(() => expect(setOv).toHaveBeenCalledWith('sr1', { firstHourPrice: 0, laterHourRate: 150, reason: 'goodwill' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('does not reload when the server refuses (409), and shows the message inline', async () => {
    mockPerms[PERM] = true;
    const reload = jest.fn();
    setOv.mockRejectedValue(new Error('An invoice already exists for this request; pricing can no longer be overridden'));
    renderModal({ canOverridePricing: true, onPricingChanged: reload });
    await screen.findByTestId('pricing-override-panel');
    fireEvent.change(screen.getByLabelText(/Rate for later hours/), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'goodwill' } });
    fireEvent.click(screen.getByText('Apply override'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/invoice already exists/);
    expect(reload).not.toHaveBeenCalled();
  });

  it('with an invoice the panel is replaced by a note (no form)', () => {
    mockPerms[PERM] = true;
    renderModal({ canOverridePricing: true }, { invoice_id: 'inv1' });
    expect(screen.getByText(/invoice already exists/)).toBeInTheDocument();
    expect(screen.queryByText('Apply override')).toBeNull();
    expect(getBd).not.toHaveBeenCalled();
  });

  it('estimate lines read sensibly when overridden', () => {
    renderModal({ canViewCosts: true }, { cost: OVERRIDDEN_COST });
    expect(screen.getByText('First hour: free')).toBeInTheDocument();
    expect(screen.getByText('Remaining 1h at $150.00/hr = $150.00')).toBeInTheDocument();
    expect(screen.getByText('Pricing adjusted')).toBeInTheDocument();
    expect(screen.getByText('Total*: $150.00')).toBeInTheDocument();
  });
});
