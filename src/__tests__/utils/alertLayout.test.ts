import { renderHook, act } from '@testing-library/react';
import {
  ALERT_LAYOUTS, ALERT_LAYOUT_STORAGE_KEY, DEFAULT_ALERT_LAYOUT, parseAlertLayout, readStoredAlertLayout, useAlertLayout,
} from '../../hooks/useAlertLayout';

beforeEach(() => window.localStorage.clear());

describe('parseAlertLayout', () => {
  it('accepts only the three ids', () => {
    expect(ALERT_LAYOUTS).toEqual(['card', 'timeline', 'table']);
    for (const id of ALERT_LAYOUTS) expect(parseAlertLayout(id)).toBe(id);
  });
  it('falls back to card for anything else', () => {
    for (const bad of ['', 'CARD', 'grid', '<script>', '__proto__', null, undefined, 5, {}, ['card']]) {
      expect(parseAlertLayout(bad)).toBe(DEFAULT_ALERT_LAYOUT);
    }
    expect(DEFAULT_ALERT_LAYOUT).toBe('card');
  });
});

describe('useAlertLayout', () => {
  it('defaults to card, persists the choice under a namespaced key and restores it', () => {
    const { result } = renderHook(() => useAlertLayout());
    expect(result.current[0]).toBe('card');
    act(() => result.current[1]('timeline'));
    expect(result.current[0]).toBe('timeline');
    expect(window.localStorage.getItem(ALERT_LAYOUT_STORAGE_KEY)).toBe('timeline');
    expect(ALERT_LAYOUT_STORAGE_KEY).toMatch(/^rts\./);
    expect(renderHook(() => useAlertLayout()).result.current[0]).toBe('timeline');
  });
  it('ignores an invalid stored value', () => {
    window.localStorage.setItem(ALERT_LAYOUT_STORAGE_KEY, '"><img src=x>');
    expect(readStoredAlertLayout()).toBe('card');
    expect(renderHook(() => useAlertLayout()).result.current[0]).toBe('card');
  });
  it('never stores an invalid value passed to the setter', () => {
    const { result } = renderHook(() => useAlertLayout());
    act(() => result.current[1]('evil' as never));
    expect(result.current[0]).toBe('card');
    expect(window.localStorage.getItem(ALERT_LAYOUT_STORAGE_KEY)).toBe('card');
  });
  it('survives unavailable storage', () => {
    const spy = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readStoredAlertLayout()).toBe('card');
    spy.mockRestore();
  });
});
