import React, { useState, useEffect } from 'react';
import { useEnhancedAuth } from '../contexts/EnhancedAuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { Lock, Eye, EyeOff, CheckCircle, AlertCircle, Check, X, Info } from 'lucide-react';
import { authService } from '../services/authService';
import {
  DEFAULT_PASSWORD_REQUIREMENTS,
  evaluatePasswordStrength,
  PasswordComplexityRequirements
} from '../types/passwordComplexity';
import { consumeSingleUseToken } from '../utils/singleUseToken';

interface ClientSetupInviteProps {
  onSuccess: () => void;
}

type VerifyState = 'checking' | 'ready' | 'error';

const ClientSetupInvite: React.FC<ClientSetupInviteProps> = ({ onSuccess }) => {
  const [verifyState, setVerifyState] = useState<VerifyState>('checking');
  const [verifyError, setVerifyError] = useState('');
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [requirements, setRequirements] = useState<PasswordComplexityRequirements>(DEFAULT_PASSWORD_REQUIREMENTS);
  const [formError, setFormError] = useState('');
  const [formFeedback, setFormFeedback] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [claimed, setClaimed] = useState(false);
  const { setUserFromTrustedDevice } = useEnhancedAuth();
  const { t } = useLanguage();

  useEffect(() => {
    // Read once and strip from the URL immediately; the in-memory copy is
    // used for verification and claiming below.
    const raw = (consumeSingleUseToken() || '').trim().slice(0, 4096);
    if (!raw) {
      setVerifyState('error');
      setVerifyError(t('setupInvite.missingToken'));
      return;
    }
    setToken(raw);

    const verify = async () => {
      try {
        const result = await authService.verifySetupInvite(raw);
        setEmail(result.email || '');
        setFirstName(result.firstName || '');
        setVerifyState('ready');
      } catch (error: unknown) {
        const code = (error as Error & { code?: string }).code;
        setVerifyError(
          code === 'USED' ? t('setupInvite.linkUsed')
          : code === 'EXPIRED' ? t('setupInvite.linkExpired')
          : t('setupInvite.linkInvalid')
        );
        setVerifyState('error');
      }
    };
    verify();

    const fetchRequirements = async () => {
      try {
        const apiBase = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001/api';
        const response = await fetch(`${apiBase}/auth/client-password-requirements`);
        const data = await response.json();
        if (data.success && data.requirements) {
          setRequirements(data.requirements);
        }
      } catch {
        setRequirements(DEFAULT_PASSWORD_REQUIREMENTS);
      }
    };
    fetchRequirements();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const strength = evaluatePasswordStrength(newPassword, requirements, { email });
  // Mirrors the server rule: name/email fields of 3+ characters, case-insensitive substring.
  const lowerPassword = newPassword.toLowerCase();
  const containsPersonalInfo = [firstName, email].some(
    (v) => v.trim().length >= 3 && lowerPassword.includes(v.trim().toLowerCase())
  );
  // Only enforced client-side when the active policy turns the rule on (server is authoritative).
  const noPersonalInfo = !requirements.preventUserInfoInPassword
    || (strength.meets.noUserInfo !== false && !containsPersonalInfo);
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const canSubmit = verifyState === 'ready' && strength.isValid && noPersonalInfo && passwordsMatch && !isSubmitting;

  const checklist: Array<{ label: string; met: boolean; info?: boolean }> = [
    { label: `At least ${requirements.minLength} characters`, met: strength.meets.minLength },
    ...(requirements.requireUppercase ? [{ label: 'One uppercase letter (A-Z)', met: strength.meets.hasUppercase }] : []),
    ...(requirements.requireLowercase ? [{ label: 'One lowercase letter (a-z)', met: strength.meets.hasLowercase }] : []),
    ...(requirements.requireNumbers ? [{ label: 'One number (0-9)', met: strength.meets.hasNumber }] : []),
    ...(requirements.requireSpecialCharacters ? [{ label: 'One special character', met: strength.meets.hasSpecialChar }] : []),
    ...(requirements.preventUserInfoInPassword ? [{ label: t('setupInvite.rule.noPersonalInfo'), met: newPassword.length > 0 && noPersonalInfo }] : []),
    // Common passwords are only known server-side: informational, never shown as pass/fail.
    ...(requirements.preventCommonPasswords ? [{ label: t('setupInvite.rule.notCommon'), met: false, info: true }] : []),
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordsMatch) {
      setFormError(t('setupInvite.passwordMismatch'));
      return;
    }
    if (!strength.isValid) {
      setFormError(t('setupInvite.requirementsHint'));
      return;
    }
    setIsSubmitting(true);
    setFormError('');
    setFormFeedback([]);
    try {
      const result = await authService.claimSetupInvite(token, newPassword.slice(0, 256));
      setClaimed(true);
      const user = result.user as Parameters<typeof setUserFromTrustedDevice>[0];
      await setUserFromTrustedDevice(user);
      // Hand off immediately: the auth state flip above already mounts the
      // dashboard, so any delay just shows a half-initialised page.
      onSuccess();
    } catch (error: unknown) {
      setFormError(error instanceof Error ? error.message : t('setupInvite.linkInvalid'));
      const feedback = (error as Error & { feedback?: unknown }).feedback;
      setFormFeedback(Array.isArray(feedback) ? feedback.filter((f): f is string => typeof f === 'string') : []);
      setIsSubmitting(false);
    }
  };

  const renderBody = () => {
    if (verifyState === 'checking') {
      return (
        <div className="text-center py-8">
          <div className="mx-auto h-12 w-12 border-b-2 border-white rounded-full animate-spin mb-4" />
          <p className="text-sm text-blue-100">{t('setupInvite.verifying')}</p>
        </div>
      );
    }

    if (verifyState === 'error') {
      return (
        <div>
          <div className="rounded-md bg-red-500/15 border border-red-400/30 p-4 flex items-start">
            <AlertCircle className="h-5 w-5 text-red-300 mr-3 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-red-100">{verifyError}</p>
          </div>
          <button
            type="button"
            onClick={() => window.location.assign('/clogin')}
            className="mt-4 w-full py-2 px-4 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
          >
            {t('setupInvite.goToLogin')}
          </button>
        </div>
      );
    }

    if (claimed) {
      return (
        <div className="rounded-md bg-green-500/15 border border-green-400/30 p-4 flex items-start">
          <CheckCircle className="h-5 w-5 text-green-300 mr-3 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-green-100">{t('setupInvite.success')}</p>
        </div>
      );
    }

    return (
      <form className="space-y-5" onSubmit={handleSubmit}>
        {email && (
          <p className="text-sm text-blue-100 text-center">
            {firstName ? `Hi ${firstName.slice(0, 100)} — ` : ''}{email.slice(0, 254)}
          </p>
        )}
        {formError && (
          <div className="rounded-md bg-red-500/15 border border-red-400/30 p-4">
            <p className="text-sm text-red-100">{formError}</p>
            {formFeedback.length > 0 && (
              <ul className="mt-2 list-disc list-inside space-y-1">
                {formFeedback.map((line, i) => (
                  <li key={i} className="text-xs text-red-100">{line}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div>
          <label htmlFor="setup-new-password" className="block text-sm font-medium text-white">
            {t('setupInvite.newPassword')}
          </label>
          <div className="mt-1 relative">
            <input
              id="setup-new-password"
              name="newPassword"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              maxLength={256}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value.slice(0, 256))}
              className="appearance-none relative block w-full px-3 py-2 pl-10 pr-10 border border-white/20 placeholder-gray-400 text-white bg-white/10 backdrop-blur-sm rounded-md focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
              placeholder={t('setupInvite.newPasswordPlaceholder')}
            />
            <Lock className="h-5 w-5 text-gray-300 absolute left-3 top-2.5" />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-3 top-2.5 text-gray-300 hover:text-white"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
          </div>
        </div>

        <div>
          <label htmlFor="setup-confirm-password" className="block text-sm font-medium text-white">
            {t('setupInvite.confirmPassword')}
          </label>
          <div className="mt-1 relative">
            <input
              id="setup-confirm-password"
              name="confirmPassword"
              type={showConfirm ? 'text' : 'password'}
              autoComplete="new-password"
              required
              maxLength={256}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value.slice(0, 256))}
              className="appearance-none relative block w-full px-3 py-2 pl-10 pr-10 border border-white/20 placeholder-gray-400 text-white bg-white/10 backdrop-blur-sm rounded-md focus:outline-none focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
              placeholder={t('setupInvite.confirmPasswordPlaceholder')}
            />
            <Lock className="h-5 w-5 text-gray-300 absolute left-3 top-2.5" />
            <button
              type="button"
              onClick={() => setShowConfirm((v) => !v)}
              className="absolute right-3 top-2.5 text-gray-300 hover:text-white"
              aria-label={showConfirm ? 'Hide password' : 'Show password'}
            >
              {showConfirm ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
          </div>
          {confirmPassword.length > 0 && !passwordsMatch && (
            <p className="mt-1 text-xs text-red-300">{t('setupInvite.passwordMismatch')}</p>
          )}
        </div>

        <div className="bg-white/5 backdrop-blur-sm rounded-lg p-4 border border-white/10">
          <p className="text-xs text-blue-200 mb-2">{t('setupInvite.requirementsHint')}</p>
          <ul className="space-y-1">
            {checklist.map((item) => (
              <li key={item.label} className="flex items-center text-xs">
                {item.info
                  ? <Info className="h-4 w-4 text-blue-300 mr-2 flex-shrink-0" />
                  : item.met
                  ? <Check className="h-4 w-4 text-green-400 mr-2 flex-shrink-0" />
                  : <X className="h-4 w-4 text-gray-400 mr-2 flex-shrink-0" />}
                <span className={item.met ? 'text-green-200' : 'text-gray-300'}>{item.label}</span>
              </li>
            ))}
          </ul>
        </div>

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full flex justify-center py-2 px-4 border border-transparent text-sm font-medium rounded-md text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isSubmitting ? t('setupInvite.submitting') : t('setupInvite.submit')}
        </button>
      </form>
    );
  };

  return (
    <div className="min-h-screen">
      <section className="relative bg-gradient-to-br from-slate-900 via-blue-900 to-slate-800 text-white min-h-screen flex items-center justify-center overflow-hidden">
        <div className="relative z-10 max-w-md w-full mx-auto px-4 sm:px-6">
          <div className="bg-white/10 backdrop-blur-sm rounded-2xl p-6 sm:p-8 shadow-2xl">
            <div className="text-center mb-6">
              <div className="mx-auto h-16 w-16 bg-white/10 backdrop-blur-sm rounded-full flex items-center justify-center">
                <CheckCircle className="h-8 w-8 text-white" />
              </div>
              <h2 className="mt-4 text-2xl sm:text-3xl font-extrabold text-white">
                {t('setupInvite.title')}
              </h2>
              <p className="mt-2 text-sm text-blue-100">
                {t('setupInvite.subtitle')}
              </p>
            </div>
            {renderBody()}
          </div>
        </div>
      </section>
    </div>
  );
};

export default ClientSetupInvite;
