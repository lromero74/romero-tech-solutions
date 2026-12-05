import { renderHook, act } from '@testing-library/react';

jest.mock('../../services/apiService', () => ({
  apiService: { get: jest.fn() },
}));

import { apiService } from '../../services/apiService';
import { useEngagementEstimate } from '../../hooks/useEngagementEstimate';

const get = apiService.get as jest.Mock;
const A = new Date('2026-12-07T17:00:00Z');
const B = new Date('2026-12-07T19:00:00Z');
const est = (total: number) => ({ success: true, data: { total } });

const flush = async (ms = 400) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('useEngagementEstimate', () => {
  beforeEach(() => { jest.useFakeTimers(); get.mockReset(); });
  afterEach(() => { jest.useRealTimers(); });

  it('does nothing without a slot', () => {
    const { result } = renderHook(() => useEngagementEstimate(null, null));
    expect(result.current).toEqual({ estimate: null, loading: false, error: false });
    expect(get).not.toHaveBeenCalled();
  });

  it('calls /client/scheduler/estimate with ISO start + minutes after the debounce', async () => {
    get.mockResolvedValue(est(75));
    const { result } = renderHook(() => useEngagementEstimate(A, 30));
    expect(result.current.loading).toBe(true);
    expect(get).not.toHaveBeenCalled(); // debounced
    await flush();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe('/client/scheduler/estimate');
    expect(get.mock.calls[0][1].params).toEqual({ start: A.toISOString(), durationMinutes: '30' });
    expect(result.current.estimate).toMatchObject({ total: 75 });
    expect(result.current.loading).toBe(false);
  });

  it('sends serviceRequestId only when rescheduling', async () => {
    get.mockResolvedValue(est(75));
    renderHook(() => useEngagementEstimate(A, 60, 'sr-123'));
    await flush();
    expect(get.mock.calls[0][1].params).toEqual({ start: A.toISOString(), durationMinutes: '60', serviceRequestId: 'sr-123' });
    get.mockClear();
    renderHook(() => useEngagementEstimate(B, 60));
    await flush();
    expect(get.mock.calls[0][1].params).not.toHaveProperty('serviceRequestId');
  });

  it('debounces rapid changes into one request', async () => {
    get.mockResolvedValue(est(75));
    const { rerender } = renderHook(({ s, m }) => useEngagementEstimate(s, m), { initialProps: { s: A, m: 30 } });
    await flush(100);
    rerender({ s: A, m: 45 });
    await flush(100);
    rerender({ s: A, m: 60 });
    await flush();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][1].params.durationMinutes).toBe('60');
  });

  it('never returns a stale price for a different slot, and aborts the stale request', async () => {
    get.mockResolvedValue(est(75));
    const { result, rerender } = renderHook(({ s, m }) => useEngagementEstimate(s, m), { initialProps: { s: A, m: 60 } });
    await flush();
    expect(result.current.estimate).toMatchObject({ total: 75 });

    let signalOfSecond: AbortSignal | undefined;
    get.mockImplementation((_u: string, opts: any) => { signalOfSecond = opts.signal; return new Promise(() => {}); });
    rerender({ s: B, m: 60 });
    // new slot: old price must be gone immediately, loading shown
    expect(result.current.estimate).toBeNull();
    expect(result.current.loading).toBe(true);
    await flush();
    rerender({ s: A, m: 120 });
    expect(signalOfSecond?.aborted).toBe(true);
  });

  it('ignores a late response for a superseded slot', async () => {
    let resolveFirst: (v: unknown) => void = () => {};
    get.mockImplementationOnce(() => new Promise(r => { resolveFirst = r; }));
    const { result, rerender } = renderHook(({ s, m }) => useEngagementEstimate(s, m), { initialProps: { s: A, m: 60 } });
    await flush();
    get.mockResolvedValueOnce(est(200));
    rerender({ s: B, m: 60 });
    await flush();
    await act(async () => { resolveFirst(est(999)); await Promise.resolve(); });
    expect(result.current.estimate).toMatchObject({ total: 200 });
  });

  it('error state on failure and on success:false', async () => {
    get.mockRejectedValue(new Error('boom'));
    const { result, rerender } = renderHook(({ s }) => useEngagementEstimate(s, 60), { initialProps: { s: A } });
    await flush();
    expect(result.current).toEqual({ estimate: null, loading: false, error: true });
    get.mockResolvedValue({ success: false });
    rerender({ s: B });
    await flush();
    expect(result.current.error).toBe(true);
  });
});
