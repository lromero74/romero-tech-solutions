import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mail } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { usePermission } from '../../hooks/usePermission';
import {
  adminMonthlyReportService,
  MonthlyReportBusinessRow,
  MonthlyReportLogRow
} from '../../services/monthlyReportService';

const MANAGE = 'manage.monthly_reports.enable';
const BTN = 'min-h-[44px] px-3 rounded-md text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-50 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-100';

const fmtDate = (iso: string | null | undefined): string => {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString();
};

const MonthlyReportsPanel: React.FC = () => {
  const { checkPermission } = usePermission();
  const canManage = checkPermission(MANAGE);
  const [rows, setRows] = useState<MonthlyReportBusinessRow[]>([]);
  const [log, setLog] = useState<MonthlyReportLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ name: string; html: string } | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, l] = await Promise.all([adminMonthlyReportService.list(), adminMonthlyReportService.log()]);
      if (!alive.current) return;
      setRows(r);
      setLog(l);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'Failed to load monthly reports');
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => { alive.current = true; load(); return () => { alive.current = false; }; }, [load]);

  const act = async (id: string, fn: () => Promise<void>, ok?: string) => {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (ok) setNotice(ok);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed');
    } finally {
      if (alive.current) setBusyId(null);
    }
  };

  const toggle = (row: MonthlyReportBusinessRow) => act(row.business_id, async () => {
    await adminMonthlyReportService.setEnabled(row.business_id, !row.monthly_report_enabled);
    await load();
  });
  const showPreview = (row: MonthlyReportBusinessRow) => act(row.business_id, async () => {
    const p = await adminMonthlyReportService.preview(row.business_id);
    setPreview({ name: row.business_name, html: p.html });
  });
  const sendTest = (row: MonthlyReportBusinessRow) => act(row.business_id, async () => {
    await adminMonthlyReportService.sendTest(row.business_id);
  }, 'Test email sent to your own address.');

  return (
    <section className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 space-y-3`} data-testid="monthly-reports-panel">
      <h2 className={`text-xl font-semibold flex items-center gap-2 ${themeClasses.text.primary}`}>
        <Mail className="w-5 h-5" aria-hidden="true" /> Monthly client reports
      </h2>
      <p className={`text-xs ${themeClasses.text.tertiary}`}>
        When enabled for a business, its primary contacts receive last month&apos;s health report on the 1st-3rd (Pacific). Off by default; each month is sent at most once.
      </p>
      {error && <div role="alert" className={`rounded-md p-3 text-sm ${themeClasses.text.error} border ${themeClasses.border.error}`}>{error}</div>}
      {notice && <div role="status" className={`text-sm ${themeClasses.text.secondary}`}>{notice}</div>}
      {loading && <div role="status" className={themeClasses.text.secondary}>Loading...</div>}

      {!loading && rows.length === 0 && !error && <div className={themeClasses.text.secondary}>No businesses found.</div>}

      {!loading && rows.length > 0 && (
        <ul className="divide-y divide-gray-200 dark:divide-gray-700">
          {rows.map((r) => (
            <li key={r.business_id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className={`font-medium break-words ${themeClasses.text.primary}`}>{r.business_name}</div>
                <div className={`text-xs ${themeClasses.text.tertiary}`}>
                  Last: {r.last_status ? `${r.last_status} (${r.last_period_start ? r.last_period_start.slice(0, 7) : '-'})` : 'never sent'}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className={`inline-flex items-center gap-2 text-sm min-h-[44px] ${themeClasses.text.secondary}`}>
                  <input
                    type="checkbox"
                    checked={r.monthly_report_enabled}
                    disabled={!canManage || busyId === r.business_id}
                    onChange={() => toggle(r)}
                    aria-label={`Monthly report enabled for ${r.business_name}`}
                  />
                  Enabled
                </label>
                <button type="button" className={BTN} disabled={busyId === r.business_id} onClick={() => showPreview(r)}>Preview</button>
                {canManage && (
                  <button type="button" className={BTN} disabled={busyId === r.business_id} onClick={() => sendTest(r)}>Send test to me</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {preview && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className={`text-sm font-medium ${themeClasses.text.primary}`}>Preview: {preview.name}</span>
            <button type="button" className={BTN} onClick={() => setPreview(null)}>Close preview</button>
          </div>
          {/* sandbox with no allow-* tokens: scripts, forms and same-origin access are all disabled */}
          <iframe title="Monthly report preview" sandbox="" srcDoc={preview.html} className="w-full h-[480px] border rounded-md bg-white" />
        </div>
      )}

      {!loading && log.length > 0 && (
        <div className="overflow-x-auto">
          <table className={`w-full text-sm ${themeClasses.text.secondary}`}>
            <caption className="text-left font-medium mb-1">Send log</caption>
            <thead><tr><th className="text-left p-1">Business</th><th className="text-left p-1">Month</th><th className="text-left p-1">Status</th><th className="text-left p-1">Recipients</th><th className="text-left p-1">Sent</th></tr></thead>
            <tbody>
              {log.map((l) => (
                <tr key={l.id}>
                  <td className="p-1 break-words">{l.business_name}</td>
                  <td className="p-1">{String(l.period_start).slice(0, 7)}</td>
                  <td className="p-1">{l.status}</td>
                  <td className="p-1">{l.recipient_count}</td>
                  <td className="p-1">{fmtDate(l.sent_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

export default MonthlyReportsPanel;
