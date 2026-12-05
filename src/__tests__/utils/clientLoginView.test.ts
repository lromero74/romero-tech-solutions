import { describe, expect, it } from '@jest/globals';
import { selectClientLoginView } from '../../utils/clientLoginView';

describe('selectClientLoginView', () => {
  it('shows the setup page for a setup-invite visit even when a client session is already saved', () => {
    expect(selectClientLoginView({ isSetupInviteVisit: true, isAuthenticated: true, isClient: true })).toBe('setup');
  });

  it('shows the setup page for a setup-invite visit when signed out', () => {
    expect(selectClientLoginView({ isSetupInviteVisit: true, isAuthenticated: false, isClient: false })).toBe('setup');
  });

  it('goes to the dashboard for a signed-in client on a normal visit', () => {
    expect(selectClientLoginView({ isSetupInviteVisit: false, isAuthenticated: true, isClient: true })).toBe('dashboard');
  });

  it('shows login otherwise (signed out, or signed in as a non-client)', () => {
    expect(selectClientLoginView({ isSetupInviteVisit: false, isAuthenticated: false, isClient: false })).toBe('login');
    expect(selectClientLoginView({ isSetupInviteVisit: false, isAuthenticated: true, isClient: false })).toBe('login');
  });
});
