import React, { useState, useEffect, useCallback } from 'react';
import { X, Save, AlertTriangle, CheckCircle, Copy, Mail } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import ServiceAreaValidator from '../../shared/ServiceAreaValidator';

export interface IndividualClientData {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  cellPhone: string;
  streetAddress1: string;
  streetAddress2: string;
  city: string;
  state: string;
  zipCode: string;
}

interface AddIndividualModalProps {
  showModal: boolean;
  onClose: () => void;
  onSubmit: (data: IndividualClientData, sendSetupEmail: boolean) => Promise<{ email: string; emailSent: boolean } | void>;
  onResendSetupEmail: (email: string) => Promise<void>;
}

const emptyForm: IndividualClientData = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  cellPhone: '',
  streetAddress1: '',
  streetAddress2: '',
  city: '',
  state: '',
  zipCode: ''
};

// Guard free-text inputs against injection: trim and cap length before submit.
const sanitize = (value: string, maxLength: number) => value.trim().slice(0, maxLength);

const AddIndividualModal: React.FC<AddIndividualModalProps> = ({
  showModal,
  onClose,
  onSubmit,
  onResendSetupEmail
}) => {
  const [formData, setFormData] = useState<IndividualClientData>(emptyForm);
  const [sendSetupEmail, setSendSetupEmail] = useState(false);
  const [serviceAreaValid, setServiceAreaValid] = useState(false);
  const [triggerValidation, setTriggerValidation] = useState<number>(0);
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [createdEmail, setCreatedEmail] = useState<string | null>(null);
  const [emailSentNotice, setEmailSentNotice] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [copied, setCopied] = useState(false);

  // Reset form when modal closes
  useEffect(() => {
    if (!showModal) {
      setFormData(emptyForm);
      setSendSetupEmail(false);
      setServiceAreaValid(false);
      setFormError('');
      setIsSubmitting(false);
      setShowConfirmModal(false);
      setCreatedEmail(null);
      setEmailSentNotice(false);
      setCopied(false);
    }
  }, [showModal]);

  const set = (field: keyof IndividualClientData) => (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    setFormData(prev => ({ ...prev, [field]: e.target.value }));
  };

  const resetAndClose = useCallback(() => {
    setFormData(emptyForm);
    setSendSetupEmail(false);
    setServiceAreaValid(false);
    setFormError('');
    setIsSubmitting(false);
    setShowConfirmModal(false);
    setCreatedEmail(null);
    setEmailSentNotice(false);
    setCopied(false);
    onClose();
  }, [onClose]);

  const hasChanges = useCallback(() => {
    return Object.values(formData).some(v => v !== '') || createdEmail !== null || sendSetupEmail;
  }, [formData, createdEmail, sendSetupEmail]);

  const handleClose = useCallback(() => {
    if (hasChanges()) {
      setShowConfirmModal(true);
    } else {
      resetAndClose();
    }
  }, [hasChanges, resetAndClose]);

  // ESC key handler
  useEffect(() => {
    const handleEscKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && showModal) {
        handleClose();
      }
    };

    if (showModal) {
      document.addEventListener('keydown', handleEscKey);
    }

    return () => {
      document.removeEventListener('keydown', handleEscKey);
    };
  }, [showModal, handleClose]);

  if (!showModal) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const data: IndividualClientData = {
      firstName: sanitize(formData.firstName, 100),
      lastName: sanitize(formData.lastName, 100),
      email: sanitize(formData.email, 254),
      phone: sanitize(formData.phone, 30),
      cellPhone: sanitize(formData.cellPhone, 30),
      streetAddress1: sanitize(formData.streetAddress1, 255),
      streetAddress2: sanitize(formData.streetAddress2, 255),
      city: sanitize(formData.city, 100),
      state: sanitize(formData.state, 100),
      zipCode: sanitize(formData.zipCode, 10)
    };

    if (!data.firstName || !data.lastName || !data.email) {
      setFormError('First name, last name, and email are required.');
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
      setFormError('Please enter a valid email address.');
      return;
    }

    if (!data.streetAddress1 || !data.city || !data.state || !data.zipCode) {
      setFormError('Complete home address information is required.');
      return;
    }

    if (!/^\d{5}$/.test(data.zipCode)) {
      setFormError('ZIP code must be exactly 5 digits.');
      return;
    }

    if (!serviceAreaValid) {
      setFormError('This address is outside our current service area.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await onSubmit(data, sendSetupEmail);
      const email = (result && result.email) || data.email;
      setCreatedEmail(email);
      setEmailSentNotice(!result || result.emailSent !== false);
      if (result && result.emailSent === false && sendSetupEmail) {
        setFormError('Individual client created, but the setup invitation could not be sent. Use Resend to retry.');
      } else {
        setFormError('');
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to create individual client.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopyEmail = async () => {
    if (!createdEmail) return;
    try {
      await navigator.clipboard.writeText(createdEmail);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setFormError('Could not copy to clipboard.');
    }
  };

  const handleResend = async () => {
    if (!createdEmail) return;
    setIsResending(true);
    setFormError('');
    try {
      await onResendSetupEmail(createdEmail);
      setEmailSentNotice(true);
      setFormError('');
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to resend setup invitation.');
    } finally {
      setIsResending(false);
    }
  };

  const inputClass = `w-full px-3 py-2 border ${themeClasses.border.primary} rounded-md ${themeClasses.bg.primary} ${themeClasses.text.primary} focus:ring-2 focus:ring-blue-500 focus:border-blue-500`;
  const labelClass = `block text-sm font-medium ${themeClasses.text.secondary} mb-2`;

  // Skipped (not failed): the setup invitation was never attempted. emailSentNotice is
  // false here because nothing was sent, and sendSetupEmail still holds the
  // submit-time opt-in value.
  const setupSkipped = !emailSentNotice && !sendSetupEmail;

  return (
    <div className={`fixed inset-0 ${themeClasses.bg.overlay} flex items-center justify-center z-50 p-4`}>
      <div className={`relative w-full max-w-2xl max-h-full ${themeClasses.bg.modal} rounded-lg shadow-2xl border ${themeClasses.border.primary} overflow-hidden flex flex-col`}>
        <div className={`flex items-center justify-between p-6 border-b ${themeClasses.border.primary}`}>
          <h3 className={`text-lg font-medium ${themeClasses.text.primary}`}>Add Individual Client</h3>
          <button
            onClick={handleClose}
            className={`${themeClasses.text.muted} hover:${themeClasses.text.secondary} ${themeClasses.bg.secondary} hover:${themeClasses.bg.hover} rounded-full p-2 transition-colors border ${themeClasses.border.primary}`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {createdEmail ? (
          <div className="p-6 overflow-y-auto flex-1">
            {setupSkipped ? (
              <div className="flex items-center p-4 rounded-md bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 mb-4">
                <CheckCircle className="w-5 h-5 text-blue-600 dark:text-blue-400 mr-3 flex-shrink-0" />
                <p className="text-sm text-blue-800 dark:text-blue-200">
                  Individual client added. No setup invitation was sent.
                </p>
              </div>
            ) : (
              <div className="flex items-center p-4 rounded-md bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 mb-4">
                <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400 mr-3 flex-shrink-0" />
                <p className="text-sm text-green-800 dark:text-green-200">
                  Individual client created. A setup invitation was sent to the address below — it expires in 7 days.
                </p>
              </div>
            )}
            <label className={labelClass}>Client login email</label>
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={createdEmail}
                className={`${inputClass} flex-1`}
              />
              <button
                type="button"
                onClick={handleCopyEmail}
                className="inline-flex items-center px-3 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-blue-600 hover:bg-blue-700"
              >
                <Copy className="w-4 h-4 mr-1" />
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            {emailSentNotice && (
              <div className="flex items-center mt-3 text-sm text-green-700 dark:text-green-300">
                <Mail className="w-4 h-4 mr-2" />
                Setup invitation sent. It contains their /clogin/setup link and expires in 7 days.
              </div>
            )}
            {formError && (
              <p className="mt-3 text-sm text-red-600 dark:text-red-400">{formError}</p>
            )}
            <div className="flex justify-end space-x-3 mt-6">
              <button
                type="button"
                onClick={handleResend}
                disabled={isResending}
                className={`px-4 py-2 border ${themeClasses.border.primary} rounded-md text-sm font-medium ${themeClasses.text.secondary} ${themeClasses.bg.primary} ${themeClasses.bg.hover} disabled:opacity-50`}
              >
                {isResending ? 'Resending...' : (setupSkipped ? 'Send setup invitation' : 'Resend setup invitation')}
              </button>
              <button
                type="button"
                onClick={resetAndClose}
                className="px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-blue-600 hover:bg-blue-700"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
          <div className="p-6 overflow-y-auto flex-1">
            {formError && (
              <div className="mb-4 p-3 rounded-md bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800">
                <p className="text-sm text-red-800 dark:text-red-200">{formError}</p>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className={labelClass}>First Name *</label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={formData.firstName}
                  onChange={set('firstName')}
                  className={inputClass}
                  placeholder="Enter first name"
                  autoComplete="given-name"
                />
              </div>
              <div>
                <label className={labelClass}>Last Name *</label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={formData.lastName}
                  onChange={set('lastName')}
                  className={inputClass}
                  placeholder="Enter last name"
                  autoComplete="family-name"
                />
              </div>
              <div>
                <label className={labelClass}>Email Address *</label>
                <input
                  type="email"
                  required
                  maxLength={254}
                  value={formData.email}
                  onChange={set('email')}
                  className={inputClass}
                  placeholder="Enter email address"
                  autoComplete="email"
                />
              </div>
              <div>
                <label className={labelClass}>Phone Number</label>
                <input
                  type="tel"
                  maxLength={30}
                  value={formData.phone}
                  onChange={set('phone')}
                  className={inputClass}
                  placeholder="Enter phone number"
                  autoComplete="tel"
                />
              </div>
              <div>
                <label className={labelClass}>Cell Phone</label>
                <input
                  type="tel"
                  maxLength={30}
                  value={formData.cellPhone}
                  onChange={set('cellPhone')}
                  className={inputClass}
                  placeholder="Enter cell phone number"
                  autoComplete="tel"
                />
              </div>
              <div>
                <label className={labelClass}>Street Address *</label>
                <input
                  type="text"
                  required
                  maxLength={255}
                  value={formData.streetAddress1}
                  onChange={set('streetAddress1')}
                  className={inputClass}
                  placeholder="Enter street address"
                  autoComplete="street-address"
                />
              </div>
              <div>
                <label className={labelClass}>Street Address 2</label>
                <input
                  type="text"
                  maxLength={255}
                  value={formData.streetAddress2}
                  onChange={set('streetAddress2')}
                  className={inputClass}
                  placeholder="Apt, suite, etc. (optional)"
                />
              </div>
              <div>
                <label className={labelClass}>City *</label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={formData.city}
                  onChange={set('city')}
                  className={inputClass}
                  placeholder="Enter city"
                  autoComplete="address-level2"
                />
              </div>
              <div>
                <label className={labelClass}>State *</label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={formData.state}
                  onChange={set('state')}
                  className={inputClass}
                  placeholder="Enter state"
                  autoComplete="address-level1"
                />
              </div>
              <div>
                <label className={labelClass}>ZIP Code *</label>
                <input
                  type="text"
                  required
                  maxLength={10}
                  inputMode="numeric"
                  pattern="\d{5}"
                  value={formData.zipCode}
                  onChange={(e) => {
                    setFormData(prev => ({ ...prev, zipCode: e.target.value }));
                    if (e.target.value.trim().length === 5) {
                      setTriggerValidation(Date.now());
                    }
                  }}
                  className={inputClass}
                  placeholder="Enter 5-digit ZIP"
                  autoComplete="postal-code"
                />
              </div>
            </div>
            <ServiceAreaValidator
              address={{
                city: formData.city,
                state: formData.state,
                zipCode: formData.zipCode,
                country: 'USA'
              }}
              onValidationChange={(isValid) => setServiceAreaValid(isValid)}
              triggerValidation={triggerValidation}
            />
            <div className="mt-4 flex items-start gap-3">
              <input
                id="send-setup-email"
                type="checkbox"
                checked={sendSetupEmail}
                onChange={(e) => setSendSetupEmail(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              <label htmlFor="send-setup-email" className={`text-sm ${themeClasses.text.secondary}`}>
                Send setup invitation
                <span className={`block text-xs ${themeClasses.text.muted}`}>
                  Off by default — leave unchecked to just add the client to your records. You can send it later from the client list. The invitation expires in 7 days.
                </span>
              </label>
            </div>
          </div>

          <div className="flex justify-end space-x-3 p-6 border-t border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
            <button
              type="button"
              onClick={handleClose}
              className={`px-4 py-2 border ${themeClasses.border.primary} rounded-md text-sm font-medium ${themeClasses.text.secondary} ${themeClasses.bg.primary} ${themeClasses.bg.hover}`}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md text-white bg-blue-600 hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
            >
              <Save className="w-4 h-4 mr-2" />
              {isSubmitting ? 'Adding...' : 'Add Individual'}
            </button>
          </div>
        </form>
        )}
      </div>

      {showConfirmModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[60] p-4">
          <div className={`${themeClasses.bg.modal} rounded-lg shadow-xl border ${themeClasses.border.primary} p-6 max-w-md w-full`}>
            <div className="flex items-center space-x-3 mb-4">
              <AlertTriangle className="w-6 h-6 text-yellow-500" />
              <h3 className={`text-lg font-medium ${themeClasses.text.primary}`}>Unsaved Changes</h3>
            </div>
            <p className={`${themeClasses.text.secondary} mb-6`}>
              You have unsaved changes. Are you sure you want to close without saving?
            </p>
            <div className="flex justify-end space-x-3">
              <button
                onClick={() => setShowConfirmModal(false)}
                className={`px-4 py-2 border ${themeClasses.border.primary} rounded-md text-sm font-medium ${themeClasses.text.secondary} ${themeClasses.bg.primary} hover:${themeClasses.bg.hover}`}
              >
                Cancel
              </button>
              <button
                onClick={resetAndClose}
                className="px-4 py-2 bg-red-600 text-white rounded-md text-sm font-medium hover:bg-red-700 focus:ring-2 focus:ring-red-500"
              >
                Discard Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AddIndividualModal;
