/**
 * AdminPricingSettings: first-engagement offer editor. Only the transport
 * edges (systemSettingsService, permission hooks, apiService) are mocked.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../services/systemSettingsService', () => ({
  systemSettingsService: {
    getFirstEngagementOffer: jest.fn(),
    saveFirstEngagementOffer: jest.fn(),
  },
}));
jest.mock('../../../services/apiService', () => ({
  __esModule: true,
  default: { get: jest.fn().mockResolvedValue({ success: true, data: [] }) },
}));
jest.mock('../../../contexts/EnhancedAuthContext', () => ({ useEnhancedAuth: () => ({ user: null }) }));

let mockPerms: Record<string, boolean> = {};
jest.mock('../../../contexts/PermissionContext', () => ({
  usePermissionContext: () => ({ hasPermission: (k: string) => !!mockPerms[k] }),
}));
jest.mock('../../../hooks/usePermission', () => ({
  usePermission: () => ({ checkPermission: (k: string) => !!mockPerms[k] }),
}));

import AdminPricingSettings from '../../../components/admin/AdminPricingSettings';
import { systemSettingsService } from '../../../services/systemSettingsService';

const mockedGet = systemSettingsService.getFirstEngagementOffer as jest.Mock;
const mockedSave = systemSettingsService.saveFirstEngagementOffer as jest.Mock;

const CATS = [{ id: '1', categoryName: 'Standard', baseHourlyRate: 75, description: '', isDefault: true, isActive: true, displayOrder: 1 }];
const OFFER = { enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true };

const setup = async () => {
  render(<AdminPricingSettings rateCategories={CATS} refreshRateCategories={jest.fn()} />);
  await waitFor(() => expect(screen.getByLabelText(/First hour price/)).toHaveValue(50));
};

describe('AdminPricingSettings first-engagement offer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPerms = { 'view.pricing_settings.enable': true, 'modify.pricing_settings.enable': true };
    mockedGet.mockResolvedValue(OFFER);
  });

  it('loads values and shows the 90-minute example from the base rate', async () => {
    await setup();
    expect(screen.getByLabelText('Offer enabled')).toBeChecked();
    expect(screen.getByText('Example: a 90-minute first engagement = $87.50')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save$/ })).toBeDisabled(); // unchanged
  });

  it('saves an edited price with the right body and shows success', async () => {
    mockedSave.mockResolvedValue({ ...OFFER, firstHourPrice: 49.5 });
    await setup();
    fireEvent.change(screen.getByLabelText(/First hour price/), { target: { value: '49.50' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    await screen.findByText('First-engagement offer saved.');
    expect(mockedSave).toHaveBeenCalledWith({ enabled: true, firstHourPrice: 49.5, laterHoursAtBaseRate: true });
  });

  it('blocks save for invalid prices (3 decimals, negative, too large)', async () => {
    await setup();
    for (const bad of ['10.123', '-1', '10001']) {
      fireEvent.change(screen.getByLabelText(/First hour price/), { target: { value: bad } });
      expect(screen.getByRole('button', { name: /^Save$/ })).toBeDisabled();
    }
    expect(mockedSave).not.toHaveBeenCalled();
  });

  it('shows a server 400 message as plain text', async () => {
    mockedSave.mockRejectedValue(new Error('Invalid first engagement offer <img src=x onerror=alert(1)>'));
    await setup();
    fireEvent.change(screen.getByLabelText(/First hour price/), { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Invalid first engagement offer <img src=x onerror=alert(1)>');
    expect(alert.querySelector('img')).toBeNull();
  });

  it('Reset restores the saved values', async () => {
    await setup();
    fireEvent.change(screen.getByLabelText(/First hour price/), { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: /^Reset$/ }));
    expect(screen.getByLabelText(/First hour price/)).toHaveValue(50);
  });

  it('without modify permission: no Save/Reset and inputs are disabled', async () => {
    mockPerms = { 'view.pricing_settings.enable': true };
    await setup();
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Reset$/ })).toBeNull();
    expect(screen.getByLabelText(/First hour price/)).toBeDisabled();
    expect(screen.getByLabelText('Offer enabled')).toBeDisabled();
  });
});
