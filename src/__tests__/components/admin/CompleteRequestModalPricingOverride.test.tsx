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
import CompleteRequestModal from '../../../components/admin/AdminServiceRequests_Modals/CompleteRequestModal';
import { parseOverrideAmount } from '../../../components/admin/AdminServiceRequests_Modals/PricingOverridePanel';

const getBd = adminService.getServiceRequestTimeBreakdown as jest.Mock;
const setOv = adminService.setServiceRequestPricingOverride as jest.Mock;
const PERM = 'override.service_request_pricing.enable';

const breakdown = (over: Record<string, unknown> = {}) => ({
  isFirstServiceRequest: false, waivedHours: '0.00',
  standardBillableHours: 0, premiumBillableHours: 1.5, emergencyBillableHours: 0, totalBillableHours: 1.5,
  baseRate: 150, standardRate: 150, premiumRate: 225, emergencyRate: 300,
  standardCost: 0, premiumCost: 337.5, emergencyCost: 0, totalCost: 337.5, firstHourCharge: 0,
  pricingOverride: null, ...over,
});
const OVERRIDDEN = breakdown({
  standardBillableHours: 0.5, premiumBillableHours: 0, totalBillableHours: 0.5,
  standardCost: 75, premiumCost: 0, totalCost: 75, firstHourCharge: 0,
  pricingOverride: { firstHourPrice: 0, laterHourRate: 150, reason: 'site said free', setByName: 'Boss Man', setAt: '2026-12-05T10:00:00Z' },
});

const renderModal = () => render(
  <ThemeProvider>
    <CompleteRequestModal
      show
      selectedRequest={{ id: 'sr1', request_number: 'SR-1' } as any}
      closureReasons={[{ id: 'c1', reason: 'Complete', description: '', requires_follow_up: false, is_active: true }]}
      selectedClosureReasonId="c1" resolutionSummary="done" actualDurationMinutes="90" equipmentUsed=""
      timeBreakdown={breakdown() as any} actionLoading={false} actionError={null}
      onClosureReasonIdChange={jest.fn()} onResolutionSummaryChange={jest.fn()} onActualDurationChange={jest.fn()}
      onEquipmentUsedChange={jest.fn()} onComplete={jest.fn()} onClose={jest.fn()} formatDuration={(m) => `${m}m`}
    />
  </ThemeProvider>
);

beforeEach(() => { jest.clearAllMocks(); mockPerms = {}; getBd.mockResolvedValue(breakdown()); });

describe('Complete Request pricing override', () => {
  it('is hidden without the permission', () => {
    renderModal();
    expect(screen.queryByTestId('pricing-override-panel')).toBeNull();
    expect(screen.queryByText('Apply override')).toBeNull();
    expect(getBd).not.toHaveBeenCalled();
  });

  it('apply sends the exact body, refreshes totals and shows who/why', async () => {
    mockPerms[PERM] = true;
    setOv.mockResolvedValue(OVERRIDDEN);
    renderModal();
    expect(await screen.findByTestId('pricing-override-panel')).toBeInTheDocument();
    expect(await screen.findByText('$337.50', { selector: 'span.text-lg' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/First hour price/), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/Rate for later hours/), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: '  site said free  ' } });
    fireEvent.click(screen.getByText('Apply override'));
    await waitFor(() => expect(setOv).toHaveBeenCalledWith('sr1', { firstHourPrice: 0, laterHourRate: 150, reason: 'site said free' }));
    expect((await screen.findAllByText(/Price overridden by Boss Man/)).length).toBeGreaterThanOrEqual(2); // summary + panel
    expect(screen.getByText('Price overridden by Boss Man: site said free')).toBeInTheDocument();
    expect(screen.getByText('$75.00', { selector: 'span.text-lg' })).toBeInTheDocument();
  });

  it('empty amount means null (normal rule)', async () => {
    mockPerms[PERM] = true;
    setOv.mockResolvedValue(OVERRIDDEN);
    renderModal();
    await screen.findByTestId('pricing-override-panel');
    fireEvent.change(screen.getByLabelText(/Rate for later hours/), { target: { value: '120.50' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'negotiated' } });
    fireEvent.click(screen.getByText('Apply override'));
    await waitFor(() => expect(setOv).toHaveBeenCalledWith('sr1', { firstHourPrice: null, laterHourRate: 120.5, reason: 'negotiated' }));
  });

  it('validates client-side: reason required, amounts bounded, at least one amount', async () => {
    mockPerms[PERM] = true;
    renderModal();
    await screen.findByTestId('pricing-override-panel');
    const first = screen.getByLabelText(/First hour price/);
    fireEvent.click(screen.getByText('Apply override'));
    expect(screen.getByRole('alert')).toHaveTextContent(/first hour price and\/or/i);
    fireEvent.change(first, { target: { value: '0' } });
    fireEvent.click(screen.getByText('Apply override'));
    expect(screen.getByRole('alert')).toHaveTextContent(/Reason is required/);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'ok reason' } });
    for (const bad of ['-1', '10001', '1.234', 'abc', '1e3']) {
      fireEvent.change(first, { target: { value: bad } });
      fireEvent.click(screen.getByText('Apply override'));
      expect(screen.getByRole('alert')).toBeInTheDocument();
    }
    expect(setOv).not.toHaveBeenCalled();
  });

  it('shows a server error as plain text, never as HTML', async () => {
    mockPerms[PERM] = true;
    setOv.mockRejectedValue(new Error('<img src=x onerror=alert(1)> An invoice already exists'));
    renderModal();
    await screen.findByTestId('pricing-override-panel');
    fireEvent.change(screen.getByLabelText(/First hour price/), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'because' } });
    fireEvent.click(screen.getByText('Apply override'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('<img src=x onerror=alert(1)> An invoice already exists');
    expect(alert.querySelector('img')).toBeNull();
  });

  it('clear sends {clear:true} and restores the normal price', async () => {
    mockPerms[PERM] = true;
    getBd.mockResolvedValue(OVERRIDDEN);
    setOv.mockResolvedValue(breakdown());
    renderModal();
    expect((await screen.findAllByText(/Price overridden by Boss Man/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('Clear override'));
    await waitFor(() => expect(setOv).toHaveBeenCalledWith('sr1', { clear: true }));
    await waitFor(() => expect(screen.queryAllByText(/Price overridden by/)).toHaveLength(0));
  });
});

describe('parseOverrideAmount', () => {
  it('parses blanks, bounds and decimals', () => {
    expect(parseOverrideAmount('', 'x')).toEqual({ value: null });
    expect(parseOverrideAmount(' 0 ', 'x')).toEqual({ value: 0 });
    expect(parseOverrideAmount('10000', 'x').value).toBe(10000);
    expect(parseOverrideAmount('10000.01', 'x').error).toBeTruthy();
    expect(parseOverrideAmount('1.005', 'x').error).toBeTruthy();
  });
});
