import React, { useState, useEffect } from 'react';
import { useClientTheme } from '../../contexts/ClientThemeContext';
import { useClientLanguage } from '../../contexts/ClientLanguageContext';
import { RoleBasedStorage } from '../../utils/roleBasedStorage';
import AlertModal from '../shared/AlertModal';
import TrustedDeviceManagement from '../shared/TrustedDeviceManagement';
import ClientPushNotificationManager from './ClientPushNotificationManager';
import ReferralCard from './ReferralCard';
import { referralService } from '../../services/referralService';
import { apiService } from '../../services/apiService';
import { detectUserTimezone, getGroupedTimezones, getTimezoneDisplayName } from '../../utils/timezoneUtils';
import {
  User,
  Lock,
  Mail,
  Phone,
  Shield,
  Eye,
  EyeOff,
  CheckCircle,
  XCircle,
  AlertTriangle,
  Save,
  RefreshCw,
  Smartphone,
  Clock,
  Bell,
  Globe,
  Gift
} from 'lucide-react';

interface ContactInfo {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  timeFormatPreference: '12h' | '24h';
  timezonePreference: string;
}

interface MFASettings {
  isEnabled: boolean;
  email: string;
  backupCodes: string[];
}

interface PasswordRequirements {
  minLength: boolean;
  hasUppercase: boolean;
  hasLowercase: boolean;
  hasNumber: boolean;
  hasSpecialChar: boolean;
}

const ClientSettings: React.FC = () => {
  const { isDarkMode } = useClientTheme();
  const { t } = useClientLanguage();
  const [activeTab, setActiveTab] = useState('profile');
  // The Referrals tab only exists while the program is switched on (server says so).
  const [referralsEnabled, setReferralsEnabled] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Contact Info State
  const [contactInfo, setContactInfo] = useState<ContactInfo>({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    timeFormatPreference: '12h',
    timezonePreference: detectUserTimezone()
  });
  const [originalContactInfo, setOriginalContactInfo] = useState<ContactInfo>({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    timeFormatPreference: '12h',
    timezonePreference: detectUserTimezone()
  });

  // Password State
  const [passwordData, setPasswordData] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  });
  const [showPasswords, setShowPasswords] = useState({
    current: false,
    new: false,
    confirm: false
  });
  const [passwordRequirements, setPasswordRequirements] = useState<PasswordRequirements>({
    minLength: false,
    hasUppercase: false,
    hasLowercase: false,
    hasNumber: false,
    hasSpecialChar: false
  });

  // MFA State
  const [mfaSettings, setMfaSettings] = useState<MFASettings>({
    isEnabled: false,
    email: '',
    backupCodes: []
  });
  const [mfaVerificationCode, setMfaVerificationCode] = useState('');
  const [showMfaSetup, setShowMfaSetup] = useState(false);
  const [showBackupCodes, setShowBackupCodes] = useState(false);
  const [showSpamFolderAlert, setShowSpamFolderAlert] = useState(false);
  const [detectedTimezone, setDetectedTimezone] = useState<string>('');

  const themeClasses = {
    container: isDarkMode
      ? 'bg-gray-800 border-gray-700'
      : 'bg-white border-gray-200',
    text: isDarkMode ? 'text-white' : 'text-gray-900',
    textSecondary: isDarkMode ? 'text-gray-300' : 'text-gray-600',
    border: isDarkMode ? 'border-gray-700' : 'border-gray-200',
    input: isDarkMode
      ? 'bg-gray-700 border-gray-600 text-white placeholder-gray-400'
      : 'bg-white border-gray-300 text-gray-900 placeholder-gray-500',
    button: isDarkMode
      ? 'bg-blue-600 hover:bg-blue-700 text-white'
      : 'bg-blue-600 hover:bg-blue-700 text-white',
    buttonSecondary: isDarkMode
      ? 'bg-gray-600 hover:bg-gray-700 text-white'
      : 'bg-gray-200 hover:bg-gray-300 text-gray-900',
    tab: isDarkMode
      ? 'border-gray-700 text-gray-300 hover:text-white'
      : 'border-gray-200 text-gray-600 hover:text-gray-900',
    tabActive: isDarkMode
      ? 'border-blue-500 text-blue-400'
      : 'border-blue-500 text-blue-600',
    card: isDarkMode
      ? 'bg-gray-750 border-gray-600'
      : 'bg-gray-50 border-gray-200'
  };

  useEffect(() => {
    let cancelled = false;
    referralService.getMyReferrals()
      .then(r => { if (!cancelled) setReferralsEnabled(r?.enabled !== false && !!r?.code); })
      .catch(() => { if (!cancelled) setReferralsEnabled(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    loadUserData();
    // Detect and display user's current timezone
    const detected = detectUserTimezone();
    setDetectedTimezone(getTimezoneDisplayName(detected));
  }, []);

  useEffect(() => {
    validatePassword(passwordData.newPassword);
  }, [passwordData.newPassword]);

  const loadUserData = async () => {
    setLoading(true);
    try {
      const authUser = JSON.parse(RoleBasedStorage.getItem('authUser') || '{}');

      // Load contact info
      const contactData = await apiService.get('/client/profile');

      // Format the phone number if it exists
      const rawPhone = contactData.data.phone || '';
      const formattedPhone = rawPhone ? formatPhoneNumber(rawPhone) : '';

      const info = {
        firstName: contactData.data.firstName || '',
        lastName: contactData.data.lastName || '',
        email: contactData.data.email || authUser.email || '',
        phone: formattedPhone,
        timeFormatPreference: (contactData.data.timeFormatPreference || '12h') as '12h' | '24h',
        timezonePreference: contactData.data.timezonePreference || detectUserTimezone()
      };
      setContactInfo(info);
      setOriginalContactInfo(info);

      // Update authUser with latest preferences to ensure it's in sync
      if (authUser) {
        if (contactData.data.timeFormatPreference) {
          authUser.timeFormatPreference = contactData.data.timeFormatPreference;
        }
        if (contactData.data.timezonePreference) {
          authUser.timezonePreference = contactData.data.timezonePreference;
        }
        RoleBasedStorage.setItem('authUser', JSON.stringify(authUser));
        console.log('📝 Synced authUser with profile preferences');
      }

      // Load MFA settings
      const mfaData = await apiService.get('/client/mfa/settings');
      setMfaSettings({
        isEnabled: mfaData.data.isEnabled || false,
        email: mfaData.data.email || contactInfo.email,
        backupCodes: mfaData.data.backupCodes || []
      });
    } catch (error) {
      console.error('Failed to load user data:', error);
      setMessage({ type: 'error', text: t('settings.errors.loadFailed') });
    } finally {
      setLoading(false);
    }
  };

  const validatePassword = (password: string) => {
    setPasswordRequirements({
      minLength: password.length >= 8,
      hasUppercase: /[A-Z]/.test(password),
      hasLowercase: /[a-z]/.test(password),
      hasNumber: /\d/.test(password),
      hasSpecialChar: /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password)
    });
  };

  const isPasswordValid = () => {
    return Object.values(passwordRequirements).every(req => req);
  };

  // Phone number formatting utilities
  const formatPhoneNumber = (value: string): string => {
    // Remove all non-digits
    const digits = value.replace(/\D/g, '');

    // Apply progressive formatting
    if (digits.length === 0) return '';
    if (digits.length <= 3) return `(${digits}`;
    if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
    if (digits.length <= 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;

    // Fallback (should not reach here)
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
  };

  const handlePhoneChange = (value: string, isBackspace = false) => {
    // Only allow digits and formatting characters
    const digits = value.replace(/\D/g, '');

    // Special handling for backspace - allow deletion through formatting
    if (isBackspace) {
      const formattedValue = formatPhoneNumber(digits);
      setContactInfo(prev => ({ ...prev, phone: formattedValue }));
      return;
    }

    // Limit to 10 digits for regular typing
    if (digits.length <= 10) {
      const formattedValue = formatPhoneNumber(value);
      setContactInfo(prev => ({ ...prev, phone: formattedValue }));
    }
  };

  // Handle backspace/delete key specifically
  const handlePhoneKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const target = e.currentTarget;
    const cursorPos = target.selectionStart || 0;
    const currentValue = target.value;

    if (e.key === 'Backspace' && cursorPos > 0) {
      e.preventDefault();

      // Find the previous digit position
      let posToRemove = cursorPos - 1;
      while (posToRemove >= 0 && !/\d/.test(currentValue[posToRemove])) {
        posToRemove--;
      }

      if (posToRemove >= 0) {
        // Remove that digit
        const newValue = currentValue.slice(0, posToRemove) + currentValue.slice(posToRemove + 1);
        handlePhoneChange(newValue, true);

        // Set cursor position after formatting
        setTimeout(() => {
          const digits = newValue.replace(/\D/g, '');
          const formattedValue = formatPhoneNumber(digits);
          const newCursorPos = Math.min(posToRemove, formattedValue.length);
          target.setSelectionRange(newCursorPos, newCursorPos);
        }, 0);
      }
    } else if (e.key === 'Delete' && cursorPos < currentValue.length) {
      e.preventDefault();

      // Find the next digit position
      let posToRemove = cursorPos;
      while (posToRemove < currentValue.length && !/\d/.test(currentValue[posToRemove])) {
        posToRemove++;
      }

      if (posToRemove < currentValue.length) {
        // Remove that digit
        const newValue = currentValue.slice(0, posToRemove) + currentValue.slice(posToRemove + 1);
        handlePhoneChange(newValue, true);

        // Set cursor position after formatting
        setTimeout(() => {
          const digits = newValue.replace(/\D/g, '');
          const formattedValue = formatPhoneNumber(digits);
          const newCursorPos = Math.min(cursorPos, formattedValue.length);
          target.setSelectionRange(newCursorPos, newCursorPos);
        }, 0);
      }
    }
  };

  const handleContactInfoSave = async () => {
    setLoading(true);
    try {
      const response = await apiService.put('/client/profile', contactInfo);
      setOriginalContactInfo(contactInfo);

      // Update authUser in storage with new preferences
      try {
        const authUser = JSON.parse(RoleBasedStorage.getItem('authUser') || '{}');
        if (authUser) {
          if (response.data?.timeFormatPreference) {
            authUser.timeFormatPreference = response.data.timeFormatPreference;
          }
          if (response.data?.timezonePreference) {
            authUser.timezonePreference = response.data.timezonePreference;
          }
          RoleBasedStorage.setItem('authUser', JSON.stringify(authUser));
          console.log('✅ Updated authUser with new preferences');
        }
      } catch (storageError) {
        console.warn('Failed to update authUser storage:', storageError);
      }

      setMessage({ type: 'success', text: t('settings.profile.updateSuccess') });
    } catch (error: any) {
      console.error('Failed to update contact info:', error);
      setMessage({ type: 'error', text: error.message || t('settings.profile.updateFailed') });
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordChange = async () => {
    if (!isPasswordValid()) {
      setMessage({ type: 'error', text: t('settings.password.requirementsFailed') });
      return;
    }

    if (passwordData.newPassword !== passwordData.confirmPassword) {
      setMessage({ type: 'error', text: t('settings.password.noMatch') });
      return;
    }

    setLoading(true);
    try {
      await apiService.post('/client/change-password', {
        currentPassword: passwordData.currentPassword,
        newPassword: passwordData.newPassword
      });
      setPasswordData({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setMessage({ type: 'success', text: t('settings.password.changeSuccess') });
    } catch (error: any) {
      console.error('Failed to change password:', error);
      setMessage({ type: 'error', text: error.message || t('settings.password.changeFailed') });
    } finally {
      setLoading(false);
    }
  };

  const handleMfaToggle = async () => {
    if (mfaSettings.isEnabled) {
      // Disable MFA
      setLoading(true);
      try {
        await apiService.post('/client/mfa/disable');
        setMfaSettings(prev => ({ ...prev, isEnabled: false, backupCodes: [] }));
        setMessage({ type: 'success', text: t('settings.security.mfaDisabled') });
      } catch (error: any) {
        console.error('Failed to disable MFA:', error);
        setMessage({ type: 'error', text: error.message || t('settings.security.mfaDisableFailed') });
      } finally {
        setLoading(false);
      }
    } else {
      // Start MFA setup
      setShowMfaSetup(true);
      await sendMfaCode();
    }
  };

  const sendMfaCode = async () => {
    setLoading(true);
    try {
      await apiService.post('/client/mfa/send-code', {
        email: contactInfo.email
      });
      setMessage({ type: 'info', text: t('settings.mfaSection.codeSent', { email: contactInfo.email }) });
      setShowSpamFolderAlert(true);
    } catch (error: any) {
      console.error('Failed to send MFA code:', error);
      setMessage({ type: 'error', text: error.message || t('settings.security.sendCodeFailed') });
    } finally {
      setLoading(false);
    }
  };

  const verifyMfaCode = async () => {
    setLoading(true);
    try {
      const data = await apiService.post('/client/mfa/verify-setup', {
        code: mfaVerificationCode,
        email: contactInfo.email
      });
      setMfaSettings({
        isEnabled: true,
        email: contactInfo.email,
        backupCodes: data.data.backupCodes || []
      });
      setShowMfaSetup(false);
      setShowBackupCodes(true);
      setMfaVerificationCode('');
      setMessage({ type: 'success', text: t('settings.security.mfaEnabled') });
    } catch (error: any) {
      console.error('Failed to verify MFA code:', error);
      setMessage({ type: 'error', text: error.message || t('settings.security.verifyFailed') });
    } finally {
      setLoading(false);
    }
  };

  const hasContactChanges = () => {
    return JSON.stringify(contactInfo) !== JSON.stringify(originalContactInfo);
  };

  const clearMessage = () => {
    setMessage(null);
  };

  if (loading && activeTab === 'profile' && !contactInfo.email) {
    return (
      <div className={`rounded-lg border p-6 ${themeClasses.container} ${themeClasses.text}`}>
        <div className="text-center py-8">
          <RefreshCw className="h-8 w-8 animate-spin mx-auto mb-4 text-gray-400" />
          <p>{t('general.loading')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className={`rounded-lg border p-4 sm:p-6 ${themeClasses.container}`}>
        <h2 className={`text-lg sm:text-xl font-semibold mb-4 sm:mb-6 ${themeClasses.text}`}>{t('settings.title')}</h2>

        {/* Message Display */}
        {message && (
          <div className={`mb-6 p-4 rounded-md border ${
            message.type === 'success' ? 'bg-green-50 border-green-200 text-green-800' :
            message.type === 'error' ? 'bg-red-50 border-red-200 text-red-800' :
            'bg-blue-50 border-blue-200 text-blue-800'
          }`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center">
                {message.type === 'success' && <CheckCircle className="h-5 w-5 mr-2" />}
                {message.type === 'error' && <XCircle className="h-5 w-5 mr-2" />}
                {message.type === 'info' && <AlertTriangle className="h-5 w-5 mr-2" />}
                <span>{message.text}</span>
              </div>
              <button onClick={clearMessage} className="text-gray-500 hover:text-gray-700">
                <XCircle className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Tab Navigation */}
        <div className="border-b mb-4 sm:mb-6 overflow-x-auto">
          <nav className="-mb-px flex space-x-4 sm:space-x-8 min-w-max sm:min-w-0">
            {[
              { id: 'profile', label: t('settings.tabs.profile', 'Profile'), icon: User },
              { id: 'password', label: t('settings.tabs.password', 'Password'), icon: Lock },
              { id: 'security', label: t('settings.tabs.security', 'Security'), icon: Shield },
              { id: 'notifications', label: t('settings.tabs.notifications', 'Notifications'), icon: Bell },
              { id: 'devices', label: t('settings.tabs.trustedDevices', 'Trusted Devices'), icon: Smartphone },
              ...(referralsEnabled ? [{ id: 'referrals', label: t('settings.tabs.referrals', 'Referrals'), icon: Gift }] : [])
            ].map(tab => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`py-2 px-1 border-b-2 font-medium text-xs sm:text-sm flex items-center whitespace-nowrap ${
                  activeTab === tab.id
                    ? `${themeClasses.tabActive} border-blue-500`
                    : `${themeClasses.tab} border-transparent`
                }`}
              >
                <tab.icon className="h-3 w-3 sm:h-4 sm:w-4 mr-1 sm:mr-2" />
                {tab.label}
              </button>
            ))}
          </nav>
        </div>

        {/* Profile Tab */}
        {activeTab === 'profile' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  {t('settings.profile.firstName')}
                </label>
                <input
                  type="text"
                  value={contactInfo.firstName}
                  onChange={(e) => setContactInfo(prev => ({ ...prev, firstName: e.target.value }))}
                  className={`w-full px-3 py-2 border rounded-md ${themeClasses.input}`}
                  placeholder={t('settings.profile.firstNamePlaceholder')}
                />
              </div>

              <div>
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  {t('settings.profile.lastName')}
                </label>
                <input
                  type="text"
                  value={contactInfo.lastName}
                  onChange={(e) => setContactInfo(prev => ({ ...prev, lastName: e.target.value }))}
                  className={`w-full px-3 py-2 border rounded-md ${themeClasses.input}`}
                  placeholder={t('settings.profile.lastNamePlaceholder')}
                />
              </div>

              <div>
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  <Mail className="h-4 w-4 inline mr-1" />
                  {t('settings.profile.email')}
                </label>
                <input
                  type="email"
                  value={contactInfo.email}
                  onChange={(e) => setContactInfo(prev => ({ ...prev, email: e.target.value }))}
                  className={`w-full px-3 py-2 border rounded-md ${themeClasses.input}`}
                  placeholder={t('settings.profile.emailPlaceholder')}
                />
              </div>

              <div>
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  <Phone className="h-4 w-4 inline mr-1" />
                  {t('settings.profile.phone')}
                </label>
                <input
                  type="tel"
                  value={contactInfo.phone}
                  onChange={(e) => handlePhoneChange(e.target.value)}
                  onKeyDown={handlePhoneKeyDown}
                  className={`w-full px-3 py-2 border rounded-md ${themeClasses.input}`}
                  placeholder={t('settings.profile.phonePlaceholder')}
                />
              </div>

              <div>
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  <Clock className="h-4 w-4 inline mr-1" />
                  {t('settings.profile.timeFormat')}
                </label>
                <select
                  value={contactInfo.timeFormatPreference}
                  onChange={(e) => setContactInfo(prev => ({ ...prev, timeFormatPreference: e.target.value as '12h' | '24h' }))}
                  className={`w-full px-3 py-2 border rounded-md ${themeClasses.input} pr-10 appearance-none bg-no-repeat bg-right`}
                  style={{
                    backgroundImage: `url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 20 20'%3e%3cpath stroke='${isDarkMode ? '%23D1D5DB' : '%236B7280'}' stroke-linecap='round' stroke-linejoin='round' stroke-width='1.5' d='M6 8l4 4 4-4'/%3e%3c/svg%3e")`,
                    backgroundPosition: 'right 0.5rem center',
                    backgroundSize: '1.5em 1.5em'
                  }}
                >
                  <option value="12h">{t('settings.profile.timeFormat12h')}</option>
                  <option value="24h">{t('settings.profile.timeFormat24h')}</option>
                </select>
              </div>

              <div className="md:col-span-2">
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  <Globe className="h-4 w-4 inline mr-1" />
                  {t('settings.profile.timezone', undefined, 'Timezone')}
                </label>
                <div className="flex gap-2">
                  <select
                    value={contactInfo.timezonePreference}
                    onChange={(e) => setContactInfo(prev => ({ ...prev, timezonePreference: e.target.value }))}
                    className={`flex-1 px-3 py-2 border rounded-md ${themeClasses.input} pr-10 appearance-none bg-no-repeat bg-right`}
                    style={{
                      backgroundImage: `url("data:image/svg+xml,%3csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 20 20'%3e%3cpath stroke='${isDarkMode ? '%23D1D5DB' : '%236B7280'}' stroke-linecap='round' stroke-linejoin='round' stroke-width='1.5' d='M6 8l4 4 4-4'/%3e%3c/svg%3e")`,
                      backgroundPosition: 'right 0.5rem center',
                      backgroundSize: '1.5em 1.5em'
                    }}
                  >
                    {Object.entries(getGroupedTimezones()).map(([region, timezones]) => (
                      <optgroup key={region} label={region}>
                        {timezones.map((tz) => (
                          <option key={tz.value} value={tz.value}>
                            {tz.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const detected = detectUserTimezone();
                      setContactInfo(prev => ({ ...prev, timezonePreference: detected }));
                    }}
                    className={`px-3 py-2 rounded-md text-sm whitespace-nowrap ${themeClasses.buttonSecondary}`}
                    title={t('settings.profile.timezoneAuto', undefined, 'Auto-detect timezone')}
                  >
                    {t('settings.profile.timezoneAuto', undefined, 'Auto-detect')}
                  </button>
                </div>
                {detectedTimezone && (
                  <p className={`text-xs mt-1 ${themeClasses.textSecondary}`}>
                    {t('settings.profile.timezoneDetected', { timezone: detectedTimezone }, 'Detected: {{timezone}}')}
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end">
              <button
                onClick={handleContactInfoSave}
                disabled={!hasContactChanges() || loading}
                className={`flex items-center justify-center px-4 py-2 rounded-md text-sm sm:text-base w-full sm:w-auto ${
                  hasContactChanges() && !loading
                    ? themeClasses.button
                    : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                }`}
              >
                {loading ? (
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 mr-2" />
                )}
                {t('settings.profile.saveChanges')}
              </button>
            </div>
          </div>
        )}

        {/* Password Tab */}
        {activeTab === 'password' && (
          <div className="space-y-6">
            <div className="space-y-4">
              <div>
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  {t('settings.password.current')}
                </label>
                <div className="relative">
                  <input
                    type={showPasswords.current ? 'text' : 'password'}
                    value={passwordData.currentPassword}
                    onChange={(e) => setPasswordData(prev => ({ ...prev, currentPassword: e.target.value }))}
                    className={`w-full px-3 py-2 border rounded-md pr-10 ${themeClasses.input}`}
                    placeholder={t('settings.password.currentPlaceholder')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPasswords(prev => ({ ...prev, current: !prev.current }))}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center"
                  >
                    {showPasswords.current ? (
                      <EyeOff className="h-4 w-4 text-gray-400" />
                    ) : (
                      <Eye className="h-4 w-4 text-gray-400" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  {t('settings.password.new')}
                </label>
                <div className="relative">
                  <input
                    type={showPasswords.new ? 'text' : 'password'}
                    value={passwordData.newPassword}
                    onChange={(e) => setPasswordData(prev => ({ ...prev, newPassword: e.target.value }))}
                    className={`w-full px-3 py-2 border rounded-md pr-10 ${themeClasses.input}`}
                    placeholder={t('settings.password.newPlaceholder')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPasswords(prev => ({ ...prev, new: !prev.new }))}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center"
                  >
                    {showPasswords.new ? (
                      <EyeOff className="h-4 w-4 text-gray-400" />
                    ) : (
                      <Eye className="h-4 w-4 text-gray-400" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className={`block text-sm font-medium mb-2 ${themeClasses.text}`}>
                  {t('settings.password.confirm')}
                </label>
                <div className="relative">
                  <input
                    type={showPasswords.confirm ? 'text' : 'password'}
                    value={passwordData.confirmPassword}
                    onChange={(e) => setPasswordData(prev => ({ ...prev, confirmPassword: e.target.value }))}
                    className={`w-full px-3 py-2 border rounded-md pr-10 ${themeClasses.input}`}
                    placeholder={t('settings.password.confirmPlaceholder')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPasswords(prev => ({ ...prev, confirm: !prev.confirm }))}
                    className="absolute inset-y-0 right-0 pr-3 flex items-center"
                  >
                    {showPasswords.confirm ? (
                      <EyeOff className="h-4 w-4 text-gray-400" />
                    ) : (
                      <Eye className="h-4 w-4 text-gray-400" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Password Requirements */}
            {passwordData.newPassword && (
              <div className={`p-4 rounded-md border ${themeClasses.card}`}>
                <h4 className={`text-sm font-medium mb-3 ${themeClasses.text}`}>{t('settings.password.requirements')}</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {[
                    { key: 'minLength', label: t('settings.password.req.minLength') },
                    { key: 'hasUppercase', label: t('settings.password.req.uppercase') },
                    { key: 'hasLowercase', label: t('settings.password.req.lowercase') },
                    { key: 'hasNumber', label: t('settings.password.req.number') },
                    { key: 'hasSpecialChar', label: t('settings.password.req.special') }
                  ].map(req => (
                    <div key={req.key} className="flex items-center">
                      {passwordRequirements[req.key as keyof PasswordRequirements] ? (
                        <CheckCircle className="h-4 w-4 text-green-500 mr-2" />
                      ) : (
                        <XCircle className="h-4 w-4 text-red-500 mr-2" />
                      )}
                      <span className={`text-sm ${themeClasses.textSecondary}`}>{req.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                onClick={handlePasswordChange}
                disabled={!passwordData.currentPassword || !isPasswordValid() || passwordData.newPassword !== passwordData.confirmPassword || loading}
                className={`flex items-center justify-center px-4 py-2 rounded-md text-sm sm:text-base w-full sm:w-auto ${
                  passwordData.currentPassword && isPasswordValid() && passwordData.newPassword === passwordData.confirmPassword && !loading
                    ? themeClasses.button
                    : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                }`}
              >
                {loading ? (
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Lock className="h-4 w-4 mr-2" />
                )}
                {t('settings.password.changeButton')}
              </button>
            </div>
          </div>
        )}

        {/* Security Tab */}
        {activeTab === 'security' && (
          <div className="space-y-6">
            <div className={`p-4 rounded-md border ${themeClasses.card}`}>
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex-1">
                  <h3 className={`text-base sm:text-lg font-medium ${themeClasses.text}`}>
                    {t('settings.security.mfaTitle')}
                  </h3>
                  <p className={`text-xs sm:text-sm ${themeClasses.textSecondary} mt-1`}>
                    {t('settings.security.mfaDescription')}
                  </p>
                  {mfaSettings.isEnabled && (
                    <p className={`text-xs sm:text-sm text-green-600 mt-2`}>
                      {t('settings.security.mfaEnabledFor', { email: mfaSettings.email })}
                    </p>
                  )}
                </div>
                <button
                  onClick={handleMfaToggle}
                  disabled={loading}
                  className={`px-4 py-2 rounded-md flex items-center justify-center text-sm sm:text-base w-full sm:w-auto whitespace-nowrap ${
                    mfaSettings.isEnabled
                      ? 'bg-red-600 hover:bg-red-700 text-white'
                      : themeClasses.button
                  }`}
                >
                  {loading ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      <Shield className="h-4 w-4 mr-2" />
                      {mfaSettings.isEnabled ? t('settings.security.disableMfa') : t('settings.security.enableMfa')}
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* MFA Setup Modal */}
            {showMfaSetup && (
              <div className={`p-4 rounded-md border ${themeClasses.card}`}>
                <h4 className={`text-base sm:text-lg font-medium mb-4 ${themeClasses.text}`}>{t('settings.security.setupMfa')}</h4>
                <p className={`text-xs sm:text-sm ${themeClasses.textSecondary} mb-4`}>
                  {t('settings.security.enterCode', { email: contactInfo.email })}
                </p>
                <div className="flex flex-col sm:flex-row gap-3 sm:space-x-4 sm:gap-0">
                  <input
                    type="text"
                    value={mfaVerificationCode}
                    onChange={(e) => setMfaVerificationCode(e.target.value)}
                    placeholder={t('settings.security.codePlaceholder')}
                    maxLength={6}
                    className={`flex-1 px-3 py-2 border rounded-md text-sm sm:text-base ${themeClasses.input}`}
                  />
                  <button
                    onClick={verifyMfaCode}
                    disabled={mfaVerificationCode.length !== 6 || loading}
                    className={`px-4 py-2 rounded-md text-sm sm:text-base whitespace-nowrap ${
                      mfaVerificationCode.length === 6 && !loading
                        ? themeClasses.button
                        : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                    }`}
                  >
                    {t('settings.security.verifyButton')}
                  </button>
                </div>
                <div className="mt-4 flex flex-col sm:flex-row gap-2 sm:space-x-2 sm:gap-0">
                  <button
                    onClick={sendMfaCode}
                    disabled={loading}
                    className={`text-xs sm:text-sm ${themeClasses.buttonSecondary} px-3 py-2 sm:py-1 rounded`}
                  >
                    {t('settings.security.resendCode')}
                  </button>
                  <button
                    onClick={() => {
                      setShowMfaSetup(false);
                      setMfaVerificationCode('');
                    }}
                    className={`text-xs sm:text-sm ${themeClasses.buttonSecondary} px-3 py-2 sm:py-1 rounded`}
                  >
                    {t('general.cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* Backup Codes Display */}
            {showBackupCodes && mfaSettings.backupCodes.length > 0 && (
              <div className={`p-4 rounded-md border border-yellow-300 bg-yellow-50`}>
                <h4 className="text-base sm:text-lg font-medium mb-2 text-yellow-800">{t('settings.security.backupCodes')}</h4>
                <p className="text-xs sm:text-sm text-yellow-700 mb-4">
                  {t('settings.security.backupCodesDesc')}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
                  {mfaSettings.backupCodes.map((code, index) => (
                    <div key={index} className="font-mono text-xs sm:text-sm bg-white p-2 rounded border">
                      {code}
                    </div>
                  ))}
                </div>
                <button
                  onClick={() => setShowBackupCodes(false)}
                  className={`${themeClasses.button} px-4 py-2 rounded-md text-sm sm:text-base w-full sm:w-auto`}
                >
                  {t('settings.security.savedCodes')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Notifications Tab */}
        {activeTab === 'notifications' && (
          <ClientPushNotificationManager />
        )}

        {/* Trusted Devices Tab */}
        {activeTab === 'devices' && (
          <TrustedDeviceManagement isDarkMode={isDarkMode} scope="client" />
        )}

        {/* Referrals Tab */}
        {activeTab === 'referrals' && referralsEnabled && <ReferralCard />}
      </div>

      {/* Spam Folder Alert Modal */}
      <AlertModal
        isOpen={showSpamFolderAlert}
        onClose={() => setShowSpamFolderAlert(false)}
        type="info"
        title={t('settings.mfaSection.spamFolderAlert.title')}
        message={t('settings.mfaSection.spamFolderAlert.message', { email: contactInfo.email })}
      />
    </div>
  );
};

export default ClientSettings;