import React, { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { usePermission } from '../../hooks/usePermission';
import { apiService } from '../../services/apiService';

// On/off switches for the automatic backup-issue and certificate-expiry alerts.
export interface AlertRuleSettings { backupEnabled: boolean; certificateEnabled: boolean }
interface Envelope<T> { success: boolean; data?: T; message?: string; errors?: string[] }

const ENDPOINT = '/admin/alert-rules/settings';
const RULES: Array<{ key: keyof AlertRuleSettings; label: string; help: string }> = [
  { key: 'backupEnabled', label: 'Backup issue alerts', help: 'Alert when a monitored device reports failing backup jobs.' },
  { key: 'certificateEnabled', label: 'Certificate expiry alerts', help: 'Alert when a certificate on a device is about to expire or has expired.' },
];

const errMsg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

const AlertRuleSwitches: React.FC = () => {
  const { checkPermission } = usePermission();
  const canView = checkPermission('view.alert_incidents.enable');
  const canManage = checkPermission('manage.alert_rules.enable');
  const [settings, setSettings] = useState<AlertRuleSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) return;
    apiService.get<Envelope<AlertRuleSettings>>(ENDPOINT)
      .then((r) => setSettings(r.data || null))
      .catch((e) => setError(errMsg(e, 'Could not load alert switches')));
  }, [canView]);

  if (!canView) return null;

  const toggle = async (key: keyof AlertRuleSettings) => {
    if (!settings || !canManage) return;
    setBusy(true); setError(null);
    try {
      const res = await apiService.put<Envelope<AlertRuleSettings>>(ENDPOINT, { ...settings, [key]: !settings[key] });
      if (res.data) setSettings(res.data);
    } catch (e) { setError(errMsg(e, 'Could not save alert switch')); }
    finally { setBusy(false); }
  };

  const btn = `px-3 py-2 min-h-[40px] text-sm rounded border ${themeClasses.border.primary} ${themeClasses.text.primary} ${themeClasses.bg.hover} disabled:opacity-50`;

  return (
    <section data-testid="alert-rule-switches" className={`rounded-lg border p-4 mb-4 ${themeClasses.bg.card} ${themeClasses.border.primary}`}>
      <h2 className={`flex items-center text-lg font-semibold mb-3 ${themeClasses.text.primary}`}>
        <BellRing className="w-5 h-5 mr-2" /> Automatic Alert Sources
      </h2>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-2">{error}</p>}
      {settings && (
        <ul className="space-y-3">
          {RULES.map((r) => (
            <li key={r.key} className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className={`text-sm font-medium ${themeClasses.text.primary}`}>
                  {r.label}: <strong data-testid={`rule-${r.key}`}>{settings[r.key] ? 'On' : 'Off'}</strong>
                </div>
                <div className={`text-xs ${themeClasses.text.tertiary}`}>{r.help}</div>
              </div>
              {canManage && (
                <button type="button" className={btn} disabled={busy} aria-label={`${settings[r.key] ? 'Turn off' : 'Turn on'} ${r.label}`}
                  onClick={() => void toggle(r.key)}>
                  {settings[r.key] ? 'Turn off' : 'Turn on'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default AlertRuleSwitches;
