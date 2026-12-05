/**
 * The scheduler prices a slot through GET /client/scheduler/estimate (server engine),
 * not local math: shows the first-engagement line, and blocks selecting until priced.
 */
import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import ResourceTimeSlotScheduler from '../../../components/client/ResourceTimeSlotScheduler';
import { ClientThemeProvider } from '../../../contexts/ClientThemeContext';
import { ClientLanguageProvider } from '../../../contexts/ClientLanguageContext';

const mockGet = jest.fn();
jest.mock('../../../services/apiService', () => ({
  apiService: {
    get: (...args: unknown[]) => mockGet(...args),
    post: jest.fn().mockResolvedValue({ success: true }),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));
jest.mock('../../../utils/timezoneUtils', () => ({
  getUserTimezone: () => 'America/Los_Angeles',
  getTimezoneDisplayName: () => 'Pacific Time',
  timezoneService: { getBusinessDayAndTime: () => ({ dayOfWeek: 1, timeString: '09:00:00' }) },
}));

const estimateData = {
  baseRate: 75, rateCategoryName: 'Standard', durationHours: 0.5, total: 162.5, subtotal: 187.5, listTotal: 187.5,
  billableMinutes: 150, billableHours: 2.5, firstHourCharge: 50,
  breakdown: [{ tierName: 'Standard', multiplier: 1, hours: 2.5, cost: 187.5 }],
  firstEngagement: { applied: true, firstHourPrice: 50, laterHourRate: 75, listTotal: 187.5, savings: 25 },
  isFirstRequest: true,
};

const setup = (estimateImpl: () => Promise<unknown>) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/client/scheduler/estimate') return estimateImpl();
    return Promise.resolve({ success: true, data: [] });
  });
};

const future = () => {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setHours(10, 0, 0, 0);
  return d;
};

const renderIt = (onSlotSelect = jest.fn()) => {
  const start = future();
  const end = new Date(start.getTime() + 30 * 60000);
  render(
    <ClientLanguageProvider>
      <ClientThemeProvider>
        <ResourceTimeSlotScheduler
          selectedDate={start}
          onSlotSelect={onSlotSelect}
          onDateChange={jest.fn()}
          onClose={jest.fn()}
          businessId="b1"
          suggestedStartTime={start}
          suggestedEndTime={end}
        />
      </ClientThemeProvider>
    </ClientLanguageProvider>
  );
  return { start, end, onSlotSelect };
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation();
  jest.spyOn(console, 'warn').mockImplementation();
  jest.spyOn(console, 'log').mockImplementation();
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ success: true, data: [] }) });
});
afterEach(() => jest.restoreAllMocks());

describe('ResourceTimeSlotScheduler server estimate', () => {
  it('requests the estimate for the selected slot and shows first-engagement pricing', async () => {
    setup(() => Promise.resolve({ success: true, data: estimateData }));
    const { start } = renderIt();
    expect(await screen.findByText('First hour of your first engagement: $50')).toBeInTheDocument();
    expect(screen.getByText('Total: $162.50')).toBeInTheDocument();
    expect(screen.getByText('Billed: 2.5 hr (1 hr minimum, 15-min increments)')).toBeInTheDocument();
    const call = mockGet.mock.calls.find(c => c[0] === '/client/scheduler/estimate')!;
    expect(call[1].params).toEqual({ start: start.toISOString(), durationMinutes: '30' });
    // old local first-hour-free banner is gone
    expect(screen.queryByText(/First Hour Comp/i)).toBeNull();
  });

  it('shows loading (no price) and disables Select until the estimate arrives', async () => {
    let resolve: (v: unknown) => void = () => {};
    setup(() => new Promise(r => { resolve = r; }));
    renderIt();
    expect(await screen.findByText('Calculating price...')).toBeInTheDocument();
    expect(screen.queryByText(/Total:/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Select Timeslot' })).toBeDisabled();
    await waitFor(() => expect(mockGet.mock.calls.some(c => c[0] === '/client/scheduler/estimate')).toBe(true));
    await act(async () => { resolve({ success: true, data: estimateData }); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Select Timeslot' })).toBeEnabled());
  });

  it('shows an error (no price) when the estimate fails', async () => {
    setup(() => Promise.reject(new Error('down')));
    renderIt();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not calculate the price');
    expect(screen.getByRole('button', { name: 'Select Timeslot' })).toBeDisabled();
  });

  it('passes the server estimate through to onSlotSelect', async () => {
    setup(() => Promise.resolve({ success: true, data: estimateData }));
    const { onSlotSelect } = renderIt();
    await screen.findByText('Total: $162.50');
    act(() => { screen.getByRole('button', { name: 'Select Timeslot' }).click(); });
    expect(onSlotSelect).toHaveBeenCalledWith('', expect.any(Date), expect.any(Date), estimateData);
  });
});
