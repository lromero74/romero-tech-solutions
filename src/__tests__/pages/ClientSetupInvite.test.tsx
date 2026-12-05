/**
 * ClientSetupInvite: shows the server's rejection reasons (feedback[]) and the
 * name/email + common-password rules the server enforces. Only the transport
 * edge (authService, fetch) is mocked.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { enTranslations } from '../../translations/en';

jest.mock('../../services/authService', () => ({
  authService: {
    verifySetupInvite: jest.fn(),
    claimSetupInvite: jest.fn(),
  },
}));

jest.mock('../../contexts/EnhancedAuthContext', () => ({
  useEnhancedAuth: () => ({ setUserFromTrustedDevice: jest.fn() }),
}));

jest.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    t: (key: string) => (enTranslations as Record<string, string>)[key] ?? key,
  }),
}));

import ClientSetupInvite from '../../pages/ClientSetupInvite';
import { authService } from '../../services/authService';

const mockedVerify = authService.verifySetupInvite as jest.Mock;
const mockedClaim = authService.claimSetupInvite as jest.Mock;

const CLIENT_REQS = {
  minLength: 6, maxLength: 128, requireUppercase: false, requireLowercase: true,
  requireNumbers: true, requireSpecialCharacters: false,
  preventCommonPasswords: true, preventUserInfoInPassword: true,
};

const setup = async () => {
  render(<ClientSetupInvite onSuccess={() => {}} />);
  await screen.findByLabelText(enTranslations['setupInvite.newPassword']);
};

describe('ClientSetupInvite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.history.pushState({}, '', '/clogin/setup?token=abc');
    mockedVerify.mockResolvedValue({ success: true, email: 'pat@example.com', firstName: 'Patricia' });
    global.fetch = jest.fn().mockResolvedValue({
      json: async () => ({ success: true, requirements: CLIENT_REQS }),
    }) as unknown as typeof fetch;
  });

  it('lists the personal-info and common-password rules when the policy enables them', async () => {
    await setup();
    expect(await screen.findByText(enTranslations['setupInvite.rule.noPersonalInfo'])).toBeInTheDocument();
    expect(screen.getByText(enTranslations['setupInvite.rule.notCommon'])).toBeInTheDocument();
  });

  it('omits those rules when the policy disables them', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      json: async () => ({
        success: true,
        requirements: { ...CLIENT_REQS, preventCommonPasswords: false, preventUserInfoInPassword: false },
      }),
    });
    await setup();
    await screen.findByText('At least 6 characters');
    expect(screen.queryByText(enTranslations['setupInvite.rule.noPersonalInfo'])).not.toBeInTheDocument();
    expect(screen.queryByText(enTranslations['setupInvite.rule.notCommon'])).not.toBeInTheDocument();
  });

  it('shows each server feedback line after a rejected claim (as text)', async () => {
    const err = new Error('Password does not meet complexity requirements') as Error & { feedback?: string[] };
    err.feedback = ['Password is too common. Please choose a more unique password', '<b>x</b> must not contain personal information'];
    mockedClaim.mockRejectedValue(err);
    await setup();
    await screen.findByText('At least 6 characters');
    fireEvent.change(screen.getByLabelText(enTranslations['setupInvite.newPassword']), { target: { value: 'abcdef12' } });
    fireEvent.change(screen.getByLabelText(enTranslations['setupInvite.confirmPassword']), { target: { value: 'abcdef12' } });
    fireEvent.click(screen.getByRole('button', { name: enTranslations['setupInvite.submit'] }));

    expect(await screen.findByText('Password does not meet complexity requirements')).toBeInTheDocument();
    expect(screen.getByText(err.feedback[0])).toBeInTheDocument();
    // rendered as literal text, not parsed as markup
    expect(screen.getByText(err.feedback[1])).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('b')).toBeNull());
  });

  it('hands off to onSuccess right after a successful claim (no delayed half-initialised dashboard)', async () => {
    mockedClaim.mockResolvedValue({ success: true, user: { id: 'u1', role: 'client' }, session: { sessionToken: 't' } });
    const onSuccess = jest.fn();
    render(<ClientSetupInvite onSuccess={onSuccess} />);
    await screen.findByLabelText(enTranslations['setupInvite.newPassword']);
    await screen.findByText('At least 6 characters');
    fireEvent.change(screen.getByLabelText(enTranslations['setupInvite.newPassword']), { target: { value: 'abcdef12' } });
    fireEvent.change(screen.getByLabelText(enTranslations['setupInvite.confirmPassword']), { target: { value: 'abcdef12' } });
    fireEvent.click(screen.getByRole('button', { name: enTranslations['setupInvite.submit'] }));

    // well under the old 1200ms delay
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1), { timeout: 500 });
  });

  it('offers a way to sign in when the link is invalid or already used', async () => {
    mockedVerify.mockRejectedValue(Object.assign(new Error('used'), { code: 'USED' }));
    render(<ClientSetupInvite onSuccess={() => {}} />);
    expect(await screen.findByText(enTranslations['setupInvite.linkUsed'])).toBeInTheDocument();
    expect(screen.getByRole('button', { name: enTranslations['setupInvite.goToLogin'] })).toBeInTheDocument();
  });
});
