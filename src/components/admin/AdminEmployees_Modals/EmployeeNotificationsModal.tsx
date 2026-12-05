import React, { useEffect, useState } from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { usePermission } from '../../../hooks/usePermission';
import { pushNotificationService } from '../../../services/pushNotificationService';
import MyAlertSubscriptions from '../MyAlertSubscriptions';

interface EmployeeNotificationsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

// Exactly the columns PUT /api/push/preferences persists (§3.1).
// mfa_codes is deliberately absent: the backend silently drops it (§2.2).
const PUSH_PREF_COLUMNS = [
  { key: 'new_client_signup', label: 'New client signup' },
  { key: 'new_service_request', label: 'New service request' },
  { key: 'service_request_updated', label: 'Service request updated' },
  { key: 'invoice_created', label: 'Invoice created' },
  { key: 'invoice_paid', label: 'Invoice paid' },
] as const;

type PushTab = 'push' | 'alerts';

const checkboxClass = `mr-2 border ${themeClasses.border.primary} text-blue-600 focus:ring-blue-500`;

/**
 * EmployeeNotificationsModal (§3.2): push prefs + alert subscriptions.
 * Compact extraction — PushNotificationManager is NOT reused as-is (it mounts
 * a DebugPanel unconditionally and carries the unpersisted mfa_codes toggle).
 */
const EmployeeNotificationsModal: React.FC<EmployeeNotificationsModalProps> = ({ isOpen, onClose }) => {
  const { checkPermission } = usePermission();
  const [tab, setTab] = useState<PushTab>('push');
  const [supported] = useState(() => {
    try {
      return pushNotificationService.isSupported();
    } catch {
      return false;
    }
  });
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prefs, setPrefs] = useState<Record<string, boolean>>({
    new_client_signup: true,
    new_service_request: true,
    service_request_updated: true,
    invoice_created: true,
    invoice_paid: true,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canSendTest = checkPermission('push_notifications.send_test');

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const [isSub, remotePrefs] = await Promise.all([
          pushNotificationService.isSubscribed().catch(() => false),
          pushNotificationService.getPreferences().catch(() => null),
        ]);
        if (cancelled) return;
        setSubscribed(isSub);
        if (remotePrefs && typeof remotePrefs === 'object') {
          setPrefs((prev) => {
            const next = { ...prev };
            for (const col of PUSH_PREF_COLUMNS) {
              if (typeof (remotePrefs as Record<string, unknown>)[col.key] === 'boolean') {
                next[col.key] = (remotePrefs as Record<string, boolean>)[col.key];
              }
            }
            return next;
          });
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load notification settings');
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

  const handleToggleSubscription = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (subscribed) {
        await pushNotificationService.unsubscribe();
        setSubscribed(false);
        setNotice('Push notifications disabled on this device.');
      } else {
        await pushNotificationService.subscribe();
        setSubscribed(true);
        setNotice('Push notifications enabled on this device.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update push subscription');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePrefs = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      // Exactly the five persisted columns — nothing else (§3.1).
      const body: Record<string, boolean> = {};
      for (const col of PUSH_PREF_COLUMNS) body[col.key] = prefs[col.key] !== false;
      await pushNotificationService.updatePreferences(body);
      setNotice('Notification preferences saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await pushNotificationService.sendTestNotification();
      setNotice('Test notification sent. Check this device.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send test notification');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b border-gray-200 dark:border-gray-700" role="tablist" aria-label="Notification settings">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'push'}
          onClick={() => setTab('push')}
          className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
            tab === 'push'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400'
              : `border-transparent ${themeClasses.text.secondary}`
          }`}
        >
          Push notifications
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'alerts'}
          onClick={() => setTab('alerts')}
          className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
            tab === 'alerts'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400'
              : `border-transparent ${themeClasses.text.secondary}`
          }`}
        >
          Alert subscriptions
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-red-200 bg-red-50 text-red-800 text-sm">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-md border border-green-200 bg-green-50 text-green-800 text-sm">{notice}</div>
      )}

      {tab === 'push' && (
        <div className="space-y-4">
          {!supported && (
            <div className={`p-3 rounded-md border ${themeClasses.border.primary} text-sm ${themeClasses.text.secondary}`}>
              Push notifications are not supported in this browser. Use a browser with service-worker
              push support over HTTPS.
            </div>
          )}
          {loading ? (
            <p className={`text-sm ${themeClasses.text.secondary}`}>Loading notification settings…</p>
          ) : (
            <>
              <div className={`${themeClasses.bg.card} p-4 rounded-lg flex items-center justify-between gap-4`}>
                <div>
                  <h4 className={`text-md font-semibold ${themeClasses.text.primary}`}>This device</h4>
                  <p className={`text-sm ${themeClasses.text.secondary}`}>
                    {subscribed ? 'Push notifications are enabled.' : 'Push notifications are disabled.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy || !supported}
                  onClick={handleToggleSubscription}
                  className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {subscribed ? 'Disable push notifications' : 'Enable push notifications'}
                </button>
              </div>

              <div className={`${themeClasses.bg.card} p-4 rounded-lg`}>
                <h4 className={`text-md font-semibold ${themeClasses.text.primary} mb-3`}>Notify me about</h4>
                <div className="space-y-2">
                  {PUSH_PREF_COLUMNS.map((col) => (
                    <label key={col.key} className="flex items-center">
                      <input
                        type="checkbox"
                        checked={prefs[col.key] !== false}
                        onChange={(e) => setPrefs((prev) => ({ ...prev, [col.key]: e.target.checked }))}
                        className={checkboxClass}
                      />
                      <span className={`text-sm ${themeClasses.text.secondary}`}>{col.label}</span>
                    </label>
                  ))}
                </div>
                <div className="flex justify-end gap-3 mt-4">
                  {canSendTest && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleSendTest}
                      className="px-4 py-2 rounded-md bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 disabled:opacity-50"
                    >
                      Send test notification
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSavePrefs}
                    className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {saving ? 'Saving…' : 'Save preferences'}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'alerts' && <MyAlertSubscriptions />}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 rounded-md bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600"
        >
          Close
        </button>
      </div>
    </div>
  );
};

export default EmployeeNotificationsModal;
