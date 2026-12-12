import { renderHook, act } from '@testing-library/react';
import { usePolledValue } from '../../../hooks/admin/usePolledValue';

const FIVE_MIN = 5 * 60 * 1000;

const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
};
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };
const advance = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); await flush(); };
const wake = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')); }); await flush(); };

describe('usePolledValue', () => {
  beforeEach(() => { jest.useFakeTimers(); setVisibility('visible'); });
  afterEach(() => { jest.useRealTimers(); setVisibility('visible'); });

  it('fetches on mount and exposes the value', async () => {
    const fn = jest.fn().mockResolvedValue('1.0.0');
    const { result } = renderHook(() => usePolledValue<string>(fn));
    await flush();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(result.current).toBe('1.0.0');
  });

  it('stays null when the first fetch is null', async () => {
    const fn = jest.fn().mockResolvedValue(null);
    const { result } = renderHook(() => usePolledValue<string>(fn));
    await flush();
    expect(result.current).toBeNull();
  });

  it('updates after 5 minutes', async () => {
    const fn = jest.fn().mockResolvedValueOnce('1.0.0').mockResolvedValue('1.1.0');
    const { result } = renderHook(() => usePolledValue<string>(fn));
    await flush();
    await advance(FIVE_MIN);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(result.current).toBe('1.1.0');
  });

  it('does not refetch on the interval while hidden', async () => {
    const fn = jest.fn().mockResolvedValue('1.0.0');
    renderHook(() => usePolledValue<string>(fn));
    await flush();
    setVisibility('hidden');
    await advance(FIVE_MIN * 3);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('refetches on becoming visible, throttled to one per 30s', async () => {
    const fn = jest.fn().mockResolvedValue('1.0.0');
    renderHook(() => usePolledValue<string>(fn));
    await flush();
    await advance(10_000);
    await wake(); // within 30s of mount fetch: throttled
    expect(fn).toHaveBeenCalledTimes(1);
    await advance(21_000);
    await wake();
    expect(fn).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(fn).toHaveBeenCalledTimes(2); // focus right after: throttled
  });

  it('does not refetch on visibilitychange to hidden', async () => {
    const fn = jest.fn().mockResolvedValue('1.0.0');
    renderHook(() => usePolledValue<string>(fn));
    await flush();
    await advance(60_000);
    setVisibility('hidden');
    await wake();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a null result keeps the previous good value', async () => {
    const fn = jest.fn().mockResolvedValueOnce('1.0.0').mockResolvedValue(null);
    const { result } = renderHook(() => usePolledValue<string>(fn));
    await flush();
    await advance(FIVE_MIN);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(result.current).toBe('1.0.0');
  });

  it('does not overlap in-flight requests', async () => {
    let resolve!: (v: string) => void;
    const fn = jest.fn().mockImplementation(() => new Promise<string>((r) => { resolve = r; }));
    renderHook(() => usePolledValue<string>(fn));
    await flush();
    await advance(FIVE_MIN);
    expect(fn).toHaveBeenCalledTimes(1);
    await act(async () => { resolve('1.0.0'); });
    await flush();
    await advance(FIVE_MIN);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('clears timers and listeners on unmount', async () => {
    const fn = jest.fn().mockResolvedValue('1.0.0');
    const { unmount } = renderHook(() => usePolledValue<string>(fn));
    await flush();
    unmount();
    await advance(FIVE_MIN * 2);
    await wake();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
