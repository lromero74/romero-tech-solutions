import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));
jest.mock('../../../services/adminService', () => ({
  adminService: {
    getServiceRequestTimeBreakdown: jest.fn(),
    getServiceRequestTimeEntries: jest.fn().mockResolvedValue({ entries: [] }),
  },
}));

import { adminService } from '../../../services/adminService';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import ServiceRequestDetailModal from '../../../components/admin/AdminServiceRequests_Modals/ServiceRequestDetailModal';

const getBd = adminService.getServiceRequestTimeBreakdown as jest.Mock;
const COST = { baseRate: 150, durationHours: 2, total: 200, billableHours: 2, breakdown: [{ tierName: 'Premium', multiplier: 1.5, hours: 2, cost: 450 }] };
const BD = { totalCost: 50, totalBillableHours: 1, firstEngagement: { applied: true, firstHourPrice: 50, laterHourRate: 150, listTotal: 225, savings: 175 }, override: null, pricingOverride: null };

const noop = jest.fn();
const renderModal = (extra: Record<string, unknown> = {}, request: Record<string, unknown> = {}) => render(
  <ThemeProvider>
    <ServiceRequestDetailModal
      {...({
        selectedRequest: { id: 'sr1', request_number: 'SR-1', title: 'T', description: 'D', created_at: '2026-12-01T10:00:00Z', status: 'Acknowledged', technician_name: 'Tech', cost: COST, invoice_id: null, hasRecordedTime: true, ...request },
        requestFiles: [], loadingFiles: false, requestNotes: [], loadingNotes: false, newNoteText: '', submittingNote: false,
        editingTitle: false, editingDescription: false, editedTitle: '', editedDescription: '', savingEdit: false,
        renamingFileId: null, newFileName: '', deletingFileId: null, uploadingFiles: false, fileUploads: [],
        newlyUploadedFileIds: [], actionError: null, actionLoading: false, otherViewers: [], apiBaseUrl: '',
        canViewCosts: true, canCompleteRequest: true, isDark: false, userTimeFormatPreference: '12h',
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

beforeEach(() => { jest.clearAllMocks(); mockPerms = {}; getBd.mockResolvedValue(BD); });

describe('Complete Request from Acknowledged with recorded time', () => {
  it('shows Complete Request (and Start Work) for Acknowledged + hasRecordedTime', async () => {
    renderModal();
    await waitFor(() => expect(getBd).toHaveBeenCalled());
    await screen.findByTestId('recorded-total');
    expect(screen.getByText('Complete Request')).toBeInTheDocument();
    expect(screen.getByText('Start Work')).toBeInTheDocument();
  });
  it('hides it for Acknowledged without recorded time, and without permission', async () => {
    const { unmount } = renderModal({}, { hasRecordedTime: false });
    expect(screen.queryByText('Complete Request')).toBeNull();
    unmount();
    renderModal({ canCompleteRequest: false });
    await screen.findByTestId('recorded-total');
    expect(screen.queryByText('Complete Request')).toBeNull();
  });
  it('Started still shows it regardless of the flag', () => {
    renderModal({}, { status: 'Started', hasRecordedTime: false });
    expect(screen.getByText('Complete Request')).toBeInTheDocument();
  });
});

describe('Estimated Cost card with recorded time', () => {
  it('shows recorded-time pricing and keeps the original booking estimate', async () => {
    renderModal();
    expect(await screen.findByText('Based on recorded time')).toBeInTheDocument();
    expect(getBd).toHaveBeenCalledWith('sr1');
    expect(screen.getByTestId('recorded-total')).toHaveTextContent('$50.00');
    expect(screen.getByText('Original booking estimate')).toBeInTheDocument();
    expect(screen.getByTestId('original-estimate')).toHaveTextContent('$200.00');
    expect(screen.getByText(/first-engagement offer applied/i)).toBeInTheDocument();
  });
  it('shows an inline error when the breakdown fails, keeping the original estimate', async () => {
    getBd.mockRejectedValue(new Error('nope'));
    renderModal();
    expect(await screen.findByTestId('recorded-error')).toBeInTheDocument();
    expect(screen.getByTestId('original-estimate')).toHaveTextContent('$200.00');
  });
  it('is unchanged without recorded time (no fetch, no recorded line)', async () => {
    renderModal({}, { hasRecordedTime: false });
    expect(screen.getByText('Total*: $200.00')).toBeInTheDocument();
    expect(screen.queryByText('Based on recorded time')).toBeNull();
    expect(getBd).not.toHaveBeenCalled();
  });
  it('hidden and not fetched without cost permissions', async () => {
    renderModal({ canViewCosts: false, canOverridePricing: false });
    expect(screen.queryByText('Estimated Cost')).toBeNull();
    await waitFor(() => expect(getBd).not.toHaveBeenCalled());
  });
});
