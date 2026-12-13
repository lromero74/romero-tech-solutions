import React, { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { usePermission } from '../../hooks/usePermission';
import { apiService } from '../../services/apiService';

// On/off switches for the automatic backup-issue, certificate-expiry and device-offline alerts.
export interface AlertRuleSettings { backupEnabled: boolean; certificateEnabled: boolean; offlineEnabled: boolean }
export interface StatisticalAlertSettings { enabled: boolean; sigmaWarn: number; sigmaCritical: number }
interface Envelope<T> { success: boolean; data?: T; message?: string; errors?: string[] }

const ENDPOINT = '/admin/alert-rules/settings';
const STAT_ENDPOINT = '/admin/alert-rules/statistical';
const ESC_ENDPOINT = '/admin/alert-rules/escalation';
const RULES: Array<{ key: keyof AlertRuleSettings; label: string; help: string }> = [
  { key: 'backupEnabled', label: 'Backup issue alerts', help: 'Alert when a monitored device reports failing backup jobs.' },
  { key: 'certificateEnabled', label: 'Certificate expiry alerts', help: 'Alert when a certificate on a device is about to expire or has expired.' },
  { key: 'offlineEnabled', label: 'Device went offline', help: 'Alert when a monitored device has not reported in for 30 minutes (critical after 4 hours; laptops 24 hours / 72 hours). Paused during maintenance windows.' },
];

const isEsc = (v: unknown): v is { enabled: boolean } => !!v && typeof (v as { enabled: unknown }).enabled === 'boolean';

const isStat = (v: unknown): v is StatisticalAlertSettings =>
  !!v && typeof (v as StatisticalAlertSettings).enabled === 'boolean'
  && Number.isFinite((v as StatisticalAlertSettings).sigmaWarn) && Number.isFinite((v as StatisticalAlertSettings).sigmaCritical);
const pickStat = (v: StatisticalAlertSettings): StatisticalAlertSettings => ({ enabled: v.enabled, sigmaWarn: v.sigmaWarn, sigmaCritical: v.sigmaCritical });

const errMsg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

const AlertRuleSwitches: React.FC = () => {
  const { checkPermission } = usePermission();
  const canView = checkPermission('view.alert_incidents.enable');
  const canManage = checkPermission('manage.alert_rules.enable');
  const [settings, setSettings] = useState<AlertRuleSettings | null>(null);
  const [stat, setStat] = useState<StatisticalAlertSettings | null>(null);
  const [sigmaWarn, setSigmaWarn] = useState('');
  const [sigmaCritical, setSigmaCritical] = useState('');
  const [esc, setEsc] = useState<{ enabled: boolean } | null>(null);
  const [escLoadFailed, setEscLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) return;
    Promise.all([
      apiService.get<Envelope<AlertRuleSettings>>(ENDPOINT),
      apiService.get<Envelope<StatisticalAlertSettings>>(STAT_ENDPOINT),
    ])
      .then(([r, st]) => {
        setSettings(r.data || null);
        if (isStat(st.data)) { setStat(pickStat(st.data)); setSigmaWarn(String(st.data.sigmaWarn)); setSigmaCritical(String(st.data.sigmaCritical)); }
      })
      .catch((e) => setError(errMsg(e, 'Could not load alert switches')));
  }, [canView]);

  // Escalation master switch loads on its own so a failure never hides the other switches. Fail-safe: unknown => shown OFF, no toggle.
  useEffect(() => {
    if (!canView) return;
    apiService.get<Envelope<{ enabled: boolean }>>(ESC_ENDPOINT)
      .then((r) => { if (isEsc(r.data)) setEsc({ enabled: r.data.enabled }); })
      .catch(() => setEscLoadFailed(true));
  }, [canView]);

  if (!canView) return null;

  const saveEsc = async (enabled: boolean) => {
    if (!canManage) return;
    setBusy(true); setError(null);
    try {
      const res = await apiService.put<Envelope<{ enabled: boolean }>>(ESC_ENDPOINT, { enabled });
      if (isEsc(res.data)) setEsc({ enabled: res.data.enabled });
    } catch (e) { setError(errMsg(e, 'Could not save escalation switch')); }
    finally { setBusy(false); }
  };

  const toggle = async (key: keyof AlertRuleSettings) => {
    if (!settings || !canManage) return;
    setBusy(true); setError(null);
    try {
      const res = await apiService.put<Envelope<AlertRuleSettings>>(ENDPOINT, { ...settings, [key]: !settings[key] });
      if (res.data) setSettings(res.data);
    } catch (e) { setError(errMsg(e, 'Could not save alert switch')); }
    finally { setBusy(false); }
  };

  const saveStat = async (next: StatisticalAlertSettings) => {
    if (!canManage) return;
    setBusy(true); setError(null);
    try {
      const res = await apiService.put<Envelope<StatisticalAlertSettings>>(STAT_ENDPOINT, next);
      if (isStat(res.data)) { setStat(pickStat(res.data)); setSigmaWarn(String(res.data.sigmaWarn)); setSigmaCritical(String(res.data.sigmaCritical)); }
    } catch (e) { setError(errMsg(e, 'Could not save statistical alerting')); }
    finally { setBusy(false); }
  };
  const sigmaWarnNum = Number(sigmaWarn);
  const sigmaCriticalNum = Number(sigmaCritical);
  const sigmasValid = sigmaWarn.trim() !== '' && sigmaCritical.trim() !== '' && Number.isFinite(sigmaWarnNum) && Number.isFinite(sigmaCriticalNum)
    && sigmaWarnNum >= 3 && sigmaWarnNum <= 6 && sigmaCriticalNum >= sigmaWarnNum && sigmaCriticalNum <= 8;
  const input = `w-24 px-2 py-2 min-h-[40px] text-sm rounded border ${themeClasses.border.primary} ${themeClasses.bg.card} ${themeClasses.text.primary}`;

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
      {stat && (
        <div data-testid="statistical-alerting" className={`mt-4 pt-3 border-t ${themeClasses.border.primary}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className={`text-sm font-medium ${themeClasses.text.primary}`}>
                Statistical alerting: <strong data-testid="rule-statistical">{stat.enabled ? 'On' : 'Off'}</strong>
              </div>
              <div className={`text-xs ${themeClasses.text.tertiary}`}>
                Alerts on unusually high CPU, memory and disk (compared to each device's own history), and on disk or memory trending toward full. Internal only. Off uses the previous fixed 2-sigma alerts.
              </div>
            </div>
            {canManage && (
              <button type="button" className={btn} disabled={busy} aria-label={`${stat.enabled ? 'Turn off' : 'Turn on'} statistical alerting`}
                onClick={() => void saveStat({ ...stat, enabled: !stat.enabled })}>
                {stat.enabled ? 'Turn off' : 'Turn on'}
              </button>
            )}
          </div>
          {canManage && (
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <label className={`text-xs ${themeClasses.text.tertiary}`}>Warning at (3-6)
                <input type="number" inputMode="decimal" step="0.1" min={3} max={6} className={`block mt-1 ${input}`} value={sigmaWarn}
                  onChange={(e) => setSigmaWarn(e.target.value)} aria-label="Warning sigma" />
              </label>
              <label className={`text-xs ${themeClasses.text.tertiary}`}>Critical at (up to 8)
                <input type="number" inputMode="decimal" step="0.1" min={3} max={8} className={`block mt-1 ${input}`} value={sigmaCritical}
                  onChange={(e) => setSigmaCritical(e.target.value)} aria-label="Critical sigma" />
              </label>
              <button type="button" className={btn} disabled={busy || !sigmasValid} aria-label="Save sigma thresholds"
                onClick={() => void saveStat({ enabled: stat.enabled, sigmaWarn: sigmaWarnNum, sigmaCritical: sigmaCriticalNum })}>
                Save thresholds
              </button>
            </div>
          )}
        </div>
      )}
      {(esc || escLoadFailed) && (
        <div data-testid="alert-escalation" className={`mt-4 pt-3 border-t ${themeClasses.border.primary}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className={`text-sm font-medium ${themeClasses.text.primary}`}>
                Alert escalation: <strong data-testid="rule-escalation">{esc?.enabled ? 'On' : 'Off'}</strong>
                {!esc && <span className={`ml-2 text-xs ${themeClasses.text.tertiary}`}>(could not load; treated as off)</span>}
              </div>
              <div className={`text-xs ${themeClasses.text.tertiary}`}>
                When on, unacknowledged alerts follow the Escalation Policies and email/SMS the chosen roles. Off sends no escalations.
              </div>
            </div>
            {canManage && esc && (
              <button type="button" className={btn} disabled={busy} aria-label={`${esc.enabled ? 'Turn off' : 'Turn on'} alert escalation`}
                onClick={() => void saveEsc(!esc.enabled)}>
                {esc.enabled ? 'Turn off' : 'Turn on'}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
};

export default AlertRuleSwitches;
