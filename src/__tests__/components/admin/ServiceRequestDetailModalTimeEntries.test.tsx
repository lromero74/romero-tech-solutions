import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockPerms: Record<string, boolean> = {};
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));
jest.mock('../../../services/adminService', () => ({
  adminService: {
    getServiceRequestTimeEntries: jest.fn(),
  },
}));

import { adminService } from '../../../services/adminService';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import ServiceRequestDetailModal from '../../../components/admin/AdminServiceRequests_Modals/ServiceRequestDetailModal';

const listEntries = adminService.getServiceRequestTimeEntries as jest.Mock;
const PERM = 'modify.service_request_time_entries.enable';


const noop = jest.fn();
const renderModal = (extra: Record<string, unknown> = {}, request: Record<string, unknown> = {}) => render(
  <ThemeProvider>
    <ServiceRequestDetailModal
      {...({
        selectedRequest: { id: 'sr1', request_number: 'SR-1', title: 'T', description: 'D', created_at: '2026-12-01T10:00:00Z', status: 'Scheduled', invoice_id: null, ...request },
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

beforeEach(() => { jest.clearAllMocks(); mockPerms = {}; listEntries.mockResolvedValue({ entries: [] }); });

describe('Service request detail: time entries panel wiring', () => {
  it('shows the panel only with the prop and the permission, independent of cost permissions', async () => {
    mockPerms[PERM] = true;
    const { unmount } = renderModal({ canModifyTimeEntries: true });
    expect(await screen.findByTestId('time-entries-panel')).toBeInTheDocument();
    unmount();
    renderModal({ canModifyTimeEntries: false });
    expect(screen.queryByTestId('time-entries-panel')).toBeNull();
  });

  it('is read-only when an invoice exists and reloads the parent after a change', async () => {
    mockPerms[PERM] = true;
    const { unmount } = renderModal({ canModifyTimeEntries: true }, { invoice_id: 'inv1' });
    expect(await screen.findByText(/invoice already exists/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add time' })).toBeNull();
    unmount();
    const reload = jest.fn();
    const add = jest.fn().mockResolvedValue({});
    (adminService as any).addServiceRequestTimeEntry = add;
    renderModal({ canModifyTimeEntries: true, onPricingChanged: reload });
    await screen.findByTestId('time-entries-panel');
    fireEvent.change(screen.getByLabelText(/^Start/), { target: { value: '2026-07-12T09:00' } });
    fireEvent.change(screen.getByLabelText(/^End/), { target: { value: '2026-07-12T10:00' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'forgot to stop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add time' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });
});
