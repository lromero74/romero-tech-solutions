import React, { useEffect, useState } from 'react';
import { useTheme, themeClasses } from '../../../contexts/ThemeContext';
import {
  COMMON_TIMEZONES,
  fetchUserTimezone,
  saveUserTimezone,
} from '../../../utils/timezoneUtils';

interface EmployeePreferencesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function listTimezones(): string[] {
  try {
    if (typeof Intl.supportedValuesOf === 'function') {
      return Intl.supportedValuesOf('timeZone');
    }
  } catch {
    // Fall through to the curated list below.
  }
  return COMMON_TIMEZONES.map((tz) => tz.value);
}

/**
 * EmployeePreferencesModal — theme + timezone ONLY (§2.3).
 * Explicitly renders no language, time-format, or MFA controls (§2.2):
 * none of those have employee write backends, so per the no-stub rule they
 * are hidden, not faked.
 */
const EmployeePreferencesModal: React.FC<EmployeePreferencesModalProps> = ({ isOpen, onClose }) => {
  const { theme, toggleTheme } = useTheme();
  const [timezone, setTimezone] = useState('America/Los_Angeles');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const current = await fetchUserTimezone('employee');
        if (!cancelled && current) setTimezone(current);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load timezone');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const ok = await saveUserTimezone(timezone, 'employee');
      if (!ok) throw new Error('Failed to save timezone preference');
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-md border border-red-200 bg-red-50 text-red-800 text-sm">{error}</div>
      )}
      {saved && (
        <div className="p-3 rounded-md border border-green-200 bg-green-50 text-green-800 text-sm">
          Preferences saved.
        </div>
      )}

      <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
        <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-2`}>Theme</h4>
        <p className={`text-sm ${themeClasses.text.secondary} mb-3`}>
          Current theme: <span className="font-medium">{theme === 'dark' ? 'Dark' : 'Light'}</span>
        </p>
        <div className="flex gap-2" role="group" aria-label="Theme">
          <button
            type="button"
            aria-pressed={theme === 'light'}
            onClick={() => {
              if (theme !== 'light') toggleTheme();
            }}
            className={`px-4 py-2 rounded-md border ${
              theme === 'light'
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-600'
            }`}
          >
            Light
          </button>
          <button
            type="button"
            aria-pressed={theme === 'dark'}
            onClick={() => {
              if (theme !== 'dark') toggleTheme();
            }}
            className={`px-4 py-2 rounded-md border ${
              theme === 'dark'
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 border-gray-300 dark:border-gray-600'
            }`}
          >
            Dark
          </button>
        </div>
      </div>

      <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
        <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-2`}>Timezone</h4>
        {loading ? (
          <p className={`text-sm ${themeClasses.text.secondary}`}>Loading timezone…</p>
        ) : (
          <div>
            <label htmlFor="self-timezone" className={`block text-sm font-medium ${themeClasses.text.secondary}`}>
              Timezone
            </label>
            <select
              id="self-timezone"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className={`mt-1 block w-full ${themeClasses.bg.primary} ${themeClasses.text.primary} border ${themeClasses.border.primary} rounded-md shadow-sm focus:ring-blue-500 focus:border-blue-500`}
            >
              {listTimezones().map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
            <p className={`mt-2 text-xs ${themeClasses.text.muted}`}>
              Service hours and alert times display in this timezone.
            </p>
          </div>
        )}
      </div>

      <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
        <p className={`text-sm ${themeClasses.text.secondary}`}>
          Push notification preferences live under Notifications in the account menu.
        </p>
      </div>

      <div className="flex justify-end gap-3">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 rounded-md bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {saving ? 'Saving…' : 'Save preferences'}
        </button>
      </div>
    </div>
  );
};

export default EmployeePreferencesModal;
