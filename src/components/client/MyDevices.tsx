import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Monitor, CheckCircle, AlertTriangle, XCircle } from 'lucide-react';
import { useClientTheme } from '../../contexts/ClientThemeContext';
import { useClientLanguage } from '../../contexts/ClientLanguageContext';
import {
  clientFleetService,
  ClientFleetReport,
  ClientFleetDevice,
  HealthReason,
  reasonParams,
  HealthStatus,
  LastSeenBucket
} from '../../services/clientFleetService';
import AgentInstallCard from './AgentInstallCard';
import MonthlyReportCard from './MonthlyReportCard';

const STATUS_STYLE: Record<HealthStatus, { chip: string; Icon: typeof CheckCircle }> = {
  green: { chip: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300', Icon: CheckCircle },
  amber: { chip: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300', Icon: AlertTriangle },
  red: { chip: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300', Icon: XCircle }
};

const STATUS_FALLBACK: Record<HealthStatus, string> = { green: 'Healthy', amber: 'Needs attention', red: 'Action needed' };
const SEEN_FALLBACK: Record<LastSeenBucket, string> = {
  online: 'Online now',
  recent: 'Seen in the last 24 hours',
  days: 'Seen in the last week',
  stale: 'Not seen in over a week',
  never: 'Has not reported in yet'
};
const OVERALL_FALLBACK: Record<HealthStatus | 'none', string> = {
  green: 'All of your devices are healthy.',
  amber: 'Some of your devices need attention.',
  red: 'Some of your devices need action.',
  none: 'No devices are being monitored yet.'
};

const isStatus = (s: unknown): s is HealthStatus => s === 'green' || s === 'amber' || s === 'red';
const pct = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? `${Math.round(n * 10) / 10}%` : '-');

const MyDevices: React.FC = () => {
  const { isDarkMode } = useClientTheme();
  const { t, language } = useClientLanguage();
  const [data, setData] = useState<ClientFleetReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [showInstall, setShowInstall] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setData(await clientFleetService.getMyFleet());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const text = isDarkMode ? 'text-white' : 'text-gray-900';
  const textSecondary = isDarkMode ? 'text-gray-300' : 'text-gray-600';
  const panel = isDarkMode ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200';
  const inner = isDarkMode ? 'bg-gray-700 border-gray-600' : 'bg-gray-50 border-gray-200';
  const btn = `min-h-[44px] px-4 inline-flex items-center justify-center gap-2 rounded-md border text-sm font-medium ${
    isDarkMode ? 'bg-gray-700 border-gray-600 text-white hover:bg-gray-600' : 'bg-white border-gray-300 text-gray-800 hover:bg-gray-50'
  }`;

  const reasonText = (r: HealthReason): string =>
    (r.code ? t(`client.devices.reason.${r.code}`, reasonParams(r.params), r.message) : r.message);

  const formatSeen = (iso: string | null): string => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(language === 'es' ? 'es' : 'en');
  };

  const overallStatus = (d: ClientFleetReport): HealthStatus | 'none' => {
    if (!d.devices.length) return 'none';
    if (d.summary.health.red > 0) return 'red';
    if (d.summary.health.amber > 0) return 'amber';
    return 'green';
  };

  const renderDevice = (dev: ClientFleetDevice) => {
    const status: HealthStatus = isStatus(dev.health_status) ? dev.health_status : 'amber';
    const { chip, Icon } = STATUS_STYLE[status];
    const name = dev.device_name || dev.hostname || t('client.devices.unnamed', 'Unnamed device');
    const os = [dev.os_type, dev.os_version].filter(Boolean).join(' ');
    const seenText = SEEN_FALLBACK[dev.last_seen_bucket] ? t(`client.devices.lastSeen.${dev.last_seen_bucket}`, SEEN_FALLBACK[dev.last_seen_bucket]) : '';
    const seenAt = formatSeen(dev.last_heartbeat);
    return (
      <li key={dev.id} data-testid="my-device-card" className={`rounded-lg border p-4 ${inner}`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className={`font-semibold break-words ${text}`}>{name}</p>
            {os && <p className={`text-sm break-words ${textSecondary}`}>{os}</p>}
          </div>
          <span className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium ${chip}`}>
            <Icon className="w-4 h-4" aria-hidden="true" />
            {t(`client.devices.status.${status}`, STATUS_FALLBACK[status])}
          </span>
        </div>
        <p className={`mt-2 text-sm ${textSecondary}`}>
          {t('client.devices.lastSeen.label', 'Last seen')}: {seenText}{seenAt ? ` (${seenAt})` : ''}
        </p>
        {dev.health_reasons.length > 0 && (
          <ul className={`mt-2 list-disc pl-5 text-sm space-y-1 ${textSecondary}`}>
            {dev.health_reasons.map((r, i) => <li key={i} className="break-words">{reasonText(r)}</li>)}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className={`text-xl font-semibold ${text}`}>{t('client.devices.title', 'My devices')}</h2>
          <p className={`text-sm ${textSecondary}`}>
            {t('client.devices.subtitle', 'A plain-language look at how your computers are doing.')}
          </p>
        </div>
        <button type="button" onClick={load} disabled={loading} className={btn} data-testid="my-devices-refresh">
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          {t('client.devices.refresh', 'Refresh')}
        </button>
      </div>

      {loading && !data && (
        <div role="status" className={`rounded-lg border p-6 text-center ${panel} ${textSecondary}`}>
          {t('client.devices.loading', 'Loading your devices...')}
        </div>
      )}

      {error && (
        <div role="alert" className={`rounded-lg border p-4 ${panel} ${text}`}>
          <p className="mb-3">{t('client.devices.error', 'We could not load your device information.')}</p>
          <button type="button" onClick={load} className={btn}>{t('client.devices.retry', 'Try again')}</button>
        </div>
      )}

      {data && !error && data.devices.length === 0 && (
        <div className={`rounded-lg border p-6 text-center ${panel}`} data-testid="my-devices-empty">
          <Monitor className={`w-10 h-10 mx-auto mb-3 ${textSecondary}`} aria-hidden="true" />
          <h3 className={`text-lg font-semibold ${text}`}>{t('client.devices.empty.title', 'No devices yet')}</h3>
          <p className={`mt-1 mb-4 text-sm ${textSecondary}`}>
            {t('client.devices.empty.body', 'Install our small monitoring app on a computer and its health will show up here.')}
          </p>
          <button type="button" onClick={() => setShowInstall((v) => !v)} className={btn}>
            {showInstall ? t('client.devices.empty.hide', 'Hide installer') : t('client.devices.empty.install', 'Install on a device')}
          </button>
          {showInstall && (
            <div className="mt-4 text-left">
              <AgentInstallCard onDeviceConnected={load} />
            </div>
          )}
        </div>
      )}

      {data && !error && data.devices.length > 0 && (
        <>
          <section className={`rounded-lg border p-4 ${panel}`} data-testid="my-devices-summary">
            <p className={`font-medium ${text}`} data-testid="my-devices-overall">
              {t(`client.devices.overall.${overallStatus(data)}`, OVERALL_FALLBACK[overallStatus(data)])}
            </p>
            <dl className="mt-3 grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className={`rounded-md border p-3 ${inner}`}>
                <dt className={`text-xs ${textSecondary}`}>{t('client.devices.summary.online', 'Devices online')}</dt>
                <dd className={`text-lg font-semibold ${text}`}>{data.summary.last_seen.online} / {data.summary.device_count}</dd>
              </div>
              <div className={`rounded-md border p-3 ${inner}`}>
                <dt className={`text-xs ${textSecondary}`}>{t('client.devices.summary.patches', 'Up to date with updates')}</dt>
                <dd className={`text-lg font-semibold ${text}`}>{pct(data.summary.patch_compliance.percent_no_pending_patches)}</dd>
              </div>
              <div className={`rounded-md border p-3 ${inner}`}>
                <dt className={`text-xs ${textSecondary}`}>{t('client.devices.summary.uptime', 'Uptime (estimate)')}</dt>
                <dd className={`text-lg font-semibold ${text}`}>{pct(data.summary.uptime.percent)}</dd>
              </div>
              <div className={`rounded-md border p-3 ${inner}`}>
                <dt className={`text-xs ${textSecondary}`}>{t('client.devices.summary.alerts', 'Open alerts')}</dt>
                <dd className={`text-lg font-semibold ${text}`}>{data.summary.open_alerts.total}</dd>
              </div>
            </dl>
            <p className={`mt-3 text-xs ${textSecondary}`}>
              {t('client.devices.summary.uptimeNote', 'Uptime is an estimate based on how often your devices check in.')}
            </p>
            {data.summary.open_alerts.total > 0 && (
              <p className={`mt-1 text-sm ${textSecondary}`}>
                {t('client.devices.summary.alertsNote', 'Our team is notified about open alerts and will follow up when needed.')}
              </p>
            )}
          </section>

          <ul className="grid grid-cols-1 md:grid-cols-2 gap-3" aria-label={t('client.devices.listLabel', 'Your devices')}>
            {data.devices.map(renderDevice)}
          </ul>
        </>
      )}
      <MonthlyReportCard />
    </div>
  );
};

export default MyDevices;
