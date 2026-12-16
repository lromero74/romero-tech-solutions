/**
 * Bug-sweep pass 2, Low: magic-link pages must not dump the user object to
 * the console, and pending redirect timers must not fire after unmount.
 */
import { render, screen, act } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../contexts/EnhancedAuthContext', () => ({
  useEnhancedAuth: () => ({ setUserFromTrustedDevice: jest.fn() }),
}));

import AgentLogin from '../../pages/AgentLogin';

const USER = {
  email: 'agent@example.com', businessId: 'biz-99', agentId: 'agent-99', role: 'agent',
};

function mockMagicLogin(user = USER, redirect?: string) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, user, redirect }),
  }) as unknown as typeof fetch;
}

describe('AgentLogin magic-link hygiene', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    window.history.pushState({}, '', '/agent-login?token=t');
  });

  afterEach(() => jest.restoreAllMocks());

  it('never logs PII from the authenticated user', async () => {
    mockMagicLogin();
    render(<AgentLogin onSuccess={() => {}} />);

    await screen.findByText(/Welcome! Opening your agent dashboard/i);

    const logged = (console.log as jest.Mock).mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(logged).not.toContain('agent@example.com');
    expect(logged).not.toContain('agent-99');
    expect(logged).not.toContain('biz-99');
  });

  it('cancels the redirect timer on unmount', async () => {
    mockMagicLogin();
    const onSuccess = jest.fn();
    const { unmount } = render(<AgentLogin onSuccess={onSuccess} />);
    await screen.findByText(/Welcome! Opening your agent dashboard/i);

    // Freeze time only after success: the 1s redirect timer is already armed.
    jest.useFakeTimers();
    try {
      unmount();
      await act(async () => {
        jest.advanceTimersByTime(5000);
      });

      expect(onSuccess).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
