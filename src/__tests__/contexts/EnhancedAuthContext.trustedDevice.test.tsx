import { render, act } from '@testing-library/react';

jest.mock('../../services/apiService', () => ({
  __esModule: true,
  apiService: {
    get: jest.fn(),
    post: jest.fn(),
    refreshCsrfToken: jest.fn(),
    setUnauthorizedHandler: jest.fn(),
    disableUnauthorizedHandling: jest.fn(),
    enableUnauthorizedHandling: jest.fn(),
  },
  default: {
    get: jest.fn(),
    post: jest.fn(),
    refreshCsrfToken: jest.fn(),
  },
}));

import { apiService } from '../../services/apiService';
import {
  EnhancedAuthProvider,
  useEnhancedAuth,
} from '../../contexts/EnhancedAuthContext';
import SessionManager from '../../utils/sessionManager';
import type { AuthUser } from '../../types/database';

const refreshCsrfToken = apiService.refreshCsrfToken as jest.Mock;
const get = apiService.get as jest.Mock;

let ctx: ReturnType<typeof useEnhancedAuth>;
const Probe = () => {
  ctx = useEnhancedAuth();
  return null;
};

const USER = { id: 'u1', email: 'agent@example.com', role: 'client', name: 'Agent' } as unknown as AuthUser;

describe('EnhancedAuthContext.setUserFromTrustedDevice', () => {
  beforeEach(() => {
    localStorage.clear();
    get.mockReset().mockResolvedValue({ success: false });
    refreshCsrfToken.mockReset().mockResolvedValue(undefined);
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it('refreshes the CSRF token for the new session so later mutations do not 403', async () => {
    render(
      <EnhancedAuthProvider>
        <Probe />
      </EnhancedAuthProvider>
    );

    await act(async () => {
      await ctx.setUserFromTrustedDevice(USER);
    });

    expect(refreshCsrfToken).toHaveBeenCalledTimes(1);
    expect(ctx.user).toEqual(expect.objectContaining({ id: 'u1' }));
  });
});

describe('EnhancedAuthContext session timeout', () => {
  beforeEach(() => {
    localStorage.clear();
    get.mockReset().mockResolvedValue({ success: false });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it('drops the session config along with the rest of the session', async () => {
    let expire: () => void = () => {};
    jest.spyOn(SessionManager.prototype, 'onExpired').mockImplementation((cb: () => void) => {
      expire = cb;
    });

    render(
      <EnhancedAuthProvider>
        <Probe />
      </EnhancedAuthProvider>
    );
    await act(async () => {
      await ctx.updateSessionConfig({ timeout: 15, warningTime: 2 });
    });
    expect(ctx.sessionConfig).not.toBeNull();

    await act(async () => {
      expire();
    });

    expect(ctx.sessionConfig).toBeNull();
  });
});
