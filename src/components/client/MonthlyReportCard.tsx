import React, { useCallback, useEffect, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import { useClientTheme } from '../../contexts/ClientThemeContext';
import { useClientLanguage } from '../../contexts/ClientLanguageContext';
import { reasonParams } from '../../services/clientFleetService';
import { clientMonthlyReportService, MonthlyReport, AlertSeverity } from '../../services/monthlyReportService';

// Read-only monthly health report for the signed-in client's own business (server-scoped). Print-friendly:
// the @media print block hides everything except this card and its controls.

const SEVERITIES: AlertSeverity[] = ['critical', 'high', 'warning', 'medium', 'low'];
const SEVERITY_FALLBACK: Record<AlertSeverity, string> = { critical: 'Critical', high: 'High', warning: 'Warning', medium: 'Medium', low: 'Low' };
const HEADLINE_FALLBACK = {
  green: 'All of your devices are healthy.',
  amber: 'Some of your devices need attention.',
  red: 'Some of your devices need action.',
  none: 'No devices are being monitored yet.'
};
const PRINT_CSS = `@media print {
  body * { visibility: hidden !important; }
  .monthly-report-print, .monthly-report-print * { visibility: visible !important; }
  .monthly-report-print { position: absolute; left: 0; top: 0; width: 100%; background: #fff !important; color: #000 !important; border: none !important; }
  .monthly-report-no-print { display: none !important; }
}`;

const pct = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? `${Math.round(n * 10) / 10}%` : '-');

const MonthlyReportCard: React.FC = () => {
  const { isDarkMode } = useClientTheme();
  const { t } = useClientLanguage();
  const [report, setReport] = useState<MonthlyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setReport(await clientMonthlyReportService.getLast());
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

  const status = report?.headline.status ?? 'none';

  return (
    <section className={`monthly-report-print rounded-lg border p-4 space-y-4 ${panel}`} data-testid="monthly-report-card">
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className={`text-lg font-semibold ${text}`}>
            {t('client.monthlyReport.title', 'Monthly health report')}{report?.period.label ? ` - ${report.period.label}` : ''}
          </h3>
        </div>
        <div className="monthly-report-no-print flex gap-2">
          <button type="button" onClick={load} disabled={loading} className={btn} aria-label={t('client.devices.refresh', 'Refresh')}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
          <button type="button" onClick={() => window.print()} disabled={!report} className={btn} data-testid="monthly-report-print">
            <Printer className="w-4 h-4" aria-hidden="true" />
            {t('client.monthlyReport.print', 'Print or save as PDF')}
          </button>
        </div>
      </div>

      {loading && <p role="status" className={textSecondary}>{t('client.monthlyReport.loading', 'Loading your report...')}</p>}

      {error && !loading && (
        <div role="alert" className={textSecondary}>
          <p>{t('client.monthlyReport.error', 'We could not load your monthly report.')}</p>
          <button type="button" onClick={load} className={`${btn} mt-2 monthly-report-no-print`}>{t('client.monthlyReport.retry', 'Try again')}</button>
        </div>
      )}

      {report && !loading && !error && (
        <>
          <p className={`font-medium ${text}`} data-testid="monthly-report-headline">
            {t(`client.monthlyReport.headline.${status}`, HEADLINE_FALLBACK[status])}
          </p>
          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className={`rounded-md border p-3 ${inner}`}>
              <dt className={`text-xs ${textSecondary}`}>{t('client.monthlyReport.devices', 'Devices monitored')}</dt>
              <dd className={`text-lg font-semibold ${text}`}>{report.devices_monitored}</dd>
            </div>
            <div className={`rounded-md border p-3 ${inner}`}>
              <dt className={`text-xs ${textSecondary}`}>{t('client.monthlyReport.uptime', 'Uptime (estimate)')}</dt>
              <dd className={`text-lg font-semibold ${text}`}>{pct(report.uptime.percent)}</dd>
            </div>
            <div className={`rounded-md border p-3 ${inner}`}>
              <dt className={`text-xs ${textSecondary}`}>{t('client.monthlyReport.patches', 'Up to date with updates')}</dt>
              <dd className={`text-lg font-semibold ${text}`}>{pct(report.patch_compliance.percent)}</dd>
            </div>
          </dl>
          <p className={`text-xs ${textSecondary}`}>
            {t('client.monthlyReport.uptimeNote', 'Uptime is an estimate based on how often your devices check in.')}
          </p>

          <div>
            <h4 className={`font-medium ${text}`}>{t('client.monthlyReport.alerts', 'Alerts this month')}</h4>
            {report.alerts.triggered > 0 ? (
              <>
                <p className={`text-sm ${textSecondary}`}>
                  {t('client.monthlyReport.alertsSummary', { raised: String(report.alerts.triggered), resolved: String(report.alerts.resolved) }, `${report.alerts.triggered} raised, ${report.alerts.resolved} resolved`)}
                </p>
                <ul className={`text-sm ${textSecondary} list-disc ml-5`}>
                  {SEVERITIES.filter((s) => report.alerts.by_severity[s].triggered > 0).map((s) => (
                    <li key={s}>{t(`client.monthlyReport.severity.${s}`, SEVERITY_FALLBACK[s])}: {report.alerts.by_severity[s].triggered} / {report.alerts.by_severity[s].resolved}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className={`text-sm ${textSecondary}`}>{t('client.monthlyReport.alertsNone', 'No alerts were raised on your devices.')}</p>
            )}
          </div>

          {report.needs_attention.length > 0 && (
            <div>
              <h4 className={`font-medium ${text}`}>{t('client.monthlyReport.attention', 'Devices needing attention')}</h4>
              <ul className="space-y-2 mt-1">
                {report.needs_attention.map((d, i) => (
                  <li key={`${d.name}-${i}`} className={`rounded-md border p-3 ${inner}`}>
                    <p className={`font-medium break-words ${text}`}>{d.name}</p>
                    <ul className={`text-sm list-disc ml-5 ${textSecondary}`}>
                      {(d.reason_items
                        ? d.reason_items.map((r) => (r.code ? t(`client.devices.reason.${r.code}`, reasonParams(r.params), r.message) : r.message))
                        : d.reasons
                      ).map((r, j) => <li key={j} className="break-words">{r}</li>)}
                    </ul>
                    <p className={`text-sm mt-1 break-words ${textSecondary}`}>
                      <strong>{t('client.monthlyReport.recommended', 'Recommended')}:</strong> {(d.recommended_action_codes
                        ? d.recommended_action_codes.map((c, k) => t(`client.monthlyReport.action.${c}`, d.recommended_actions[k] ?? ''))
                        : d.recommended_actions
                      ).join(' ')}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {report.what_we_did.length > 0 && (
            <div>
              <h4 className={`font-medium ${text}`}>{t('client.monthlyReport.didForYou', 'What we did for you')}</h4>
              <ul className={`text-sm list-disc ml-5 ${textSecondary}`}>
                {(report.what_we_did_items
                  ? report.what_we_did_items.map((w) => t(`client.monthlyReport.did.${w.code}`, reasonParams(w.params), w.message))
                  : report.what_we_did
                ).map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
};

export default MonthlyReportCard;
