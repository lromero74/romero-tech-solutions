// CSRF self-heal: a stale cached token (cookie replaced by another tab/login)
// yields 403 'invalid csrf token'; apiService must refetch and retry once.
jest.mock('../../utils/roleBasedStorage', () => ({
  RoleBasedStorage: { getItem: jest.fn(() => null), setItem: jest.fn(), removeItem: jest.fn() },
}));

import { apiService } from '../../services/apiService';

const json = (status: number, body: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    json: async () => body,
    clone() { return this; },
  }) as unknown as Response;

const csrfOk = (token: string) => json(200, { success: true, csrfToken: token });

let fetchMock: jest.Mock;
let logSpy: jest.SpyInstance;

beforeEach(() => {
  fetchMock = jest.fn();
  (global as unknown as { fetch: jest.Mock }).fetch = fetchMock;
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  apiService.updateCsrfToken('stale-token');
});
afterEach(() => logSpy.mockRestore());

const headerOf = (call: unknown[]) =>
  ((call[1] as RequestInit).headers as Record<string, string>)['x-csrf-token'];

describe('apiService CSRF retry', () => {
  it('refetches token and retries once on 403 invalid csrf token', async () => {
    fetchMock
      .mockResolvedValueOnce(json(403, { success: false, message: 'Invalid CSRF token' }))
      .mockResolvedValueOnce(csrfOk('fresh-token'))
      .mockResolvedValueOnce(json(200, { success: true, ok: 1 }));

    const res = await apiService.patch('/x', { a: 1 });

    expect(res).toEqual({ success: true, ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(headerOf(fetchMock.mock.calls[0])).toBe('stale-token');
    expect(String(fetchMock.mock.calls[1][0])).toContain('/csrf-token');
    expect(headerOf(fetchMock.mock.calls[2])).toBe('fresh-token');
    expect((fetchMock.mock.calls[2][1] as RequestInit).body).toBe(JSON.stringify({ a: 1 }));
  });

  it('does not retry other 403s', async () => {
    fetchMock.mockResolvedValueOnce(json(403, { message: 'Permission denied' }));
    await expect(apiService.post('/x', {})).rejects.toThrow('Permission denied');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries only once when the retry also fails csrf', async () => {
    fetchMock
      .mockResolvedValueOnce(json(403, { message: 'invalid csrf token' }))
      .mockResolvedValueOnce(csrfOk('fresh-token'))
      .mockResolvedValueOnce(json(403, { message: 'invalid csrf token' }));
    await expect(apiService.delete('/x')).rejects.toThrow(/invalid csrf token/i);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('never triggers for GET', async () => {
    fetchMock.mockResolvedValueOnce(json(403, { message: 'invalid csrf token' }));
    await expect(apiService.get('/x')).rejects.toThrow(/invalid csrf token/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
