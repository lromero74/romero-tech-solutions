export type ClientLoginView = 'setup' | 'dashboard' | 'login';

/**
 * Which view /clogin shows. A setup-invite link must win over a saved session:
 * otherwise a browser that is already signed in (for example right after the
 * invite was used) skips the setup page, so the link looks like it "just logs
 * you in" instead of reporting that it was already used.
 */
export const selectClientLoginView = (state: {
  isSetupInviteVisit: boolean;
  isAuthenticated: boolean;
  isClient: boolean;
}): ClientLoginView => {
  if (state.isSetupInviteVisit) return 'setup';
  if (state.isAuthenticated && state.isClient) return 'dashboard';
  return 'login';
};
