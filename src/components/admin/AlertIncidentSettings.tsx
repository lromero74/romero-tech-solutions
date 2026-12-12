import React, { useEffect, useState } from 'react';
import { themeClasses } from '../../contexts/ThemeContext';
import { usePermission } from '../../hooks/usePermission';
import { apiService } from '../../services/apiService';

// Configuration for automatic internal alert incidents (moved off the Alert History page).
interface Settings { enabled: boolean; minSeverity: string; dedupeHours: number }
interface Envelope<T> { success: boolean; data?: T; message?: string; errors?: string[] }

const SEVERITIES = ['critical', 'high', 'medium', 'warning', 'low'];
const ENDPOINT = '/admin/alert-incidents/settings';
const errMsg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

const AlertIncidentSettings: React.FC = () => {
  const { checkPermission } = usePermission();
  const canView = checkPermission('view.alert_incidents.enable');
  const canManage = checkPermission('manage.alert_incidents.enable');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) return;
    apiService.get<Envelope<Settings>>(ENDPOINT)
      .then((r) => setSettings(r.data || null)).catch(() => setSettings(null));
  }, [canView]);

  if (!canView) return null;

  const save = async (patch: Partial<Settings>) => {
    if (!settings) return;
    setBusy(true); setError(null);
    try {
      const res = await apiService.put<Envelope<Settings>>(ENDPOINT, { ...settings, ...patch });
      if (res.data) setSettings(res.data);
    } catch (e) { setError(errMsg(e, 'Action failed')); }
    finally { setBusy(false); }
  };

  const btn = `px-3 py-2 min-h-[40px] text-sm rounded border ${themeClasses.border.primary} ${themeClasses.text.primary} ${themeClasses.bg.hover} disabled:opacity-50`;
  if (!settings && !error) return null;

  return (
    <section data-testid="alert-incident-settings" className={`rounded-lg border p-4 mb-4 ${themeClasses.bg.card} ${themeClasses.border.primary}`}>
      <h2 className={`text-lg font-semibold mb-2 ${themeClasses.text.primary}`}>Alert Incidents</h2>
      <p className={`text-xs mb-3 ${themeClasses.text.tertiary}`}>
        Internal only: incidents group serious monitoring alerts for staff follow-up. They are not service requests and are never shown to or billed to clients.
      </p>
      {error && <p role="alert" className={`text-sm mb-2 ${themeClasses.text.error}`}>{error}</p>}
      {settings && (
        <div data-testid="incident-settings" className={`flex flex-wrap items-center gap-3 text-sm ${themeClasses.text.secondary}`}>
          <span>Automatic incidents: <strong data-testid="incident-enabled">{settings.enabled ? 'On' : 'Off'}</strong></span>
          {canManage && (
            <>
              <button type="button" className={btn} disabled={busy} onClick={() => void save({ enabled: !settings.enabled })}>
                {settings.enabled ? 'Turn off' : 'Turn on'}
              </button>
              <label>Min severity{' '}
                <select aria-label="Minimum severity" value={settings.minSeverity} disabled={busy}
                  onChange={(e) => void save({ minSeverity: e.target.value })}
                  className={`px-2 py-2 min-h-[40px] rounded border ${themeClasses.border.primary} ${themeClasses.bg.primary} ${themeClasses.text.primary}`}>
                  {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            </>
          )}
        </div>
      )}
    </section>
  );
};

export default AlertIncidentSettings;
