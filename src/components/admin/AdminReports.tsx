import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, Download, RefreshCw } from 'lucide-react';
import { themeClasses } from '../../contexts/ThemeContext';
import { usePermission } from '../../hooks/usePermission';
import MonthlyReportsPanel from './MonthlyReportsPanel';
import {
  fleetReportService,
  downloadBlob,
  FleetBusiness,
  FleetDevice,
  FleetReport,
  HealthStatus
} from '../../services/fleetReportService';

const PERMISSION = 'view.fleet_reports.enable';
const DAY_OPTIONS = [7, 30, 90];

const INPUT = 'w-full px-3 py-2 border rounded-md bg-white dark:bg-gray-700 border-gray-300 dark:border-gray-600 text-gray-900 dark:text-gray-100';
const BTN = 'min-h-[44px] px-4 rounded-md text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-50';
const BTN_PRIMARY = `${BTN} bg-blue-600 hover:bg-blue-700 text-white`;
const BTN_SECONDARY = `${BTN} bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-100`;

const HEALTH_CHIP: Record<HealthStatus, string> = {
  green: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  amber: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  red: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
};

const UPTIME_NOTE = 'ESTIMATE: derived from gaps in agent health samples (15-minute buckets), not from a measured uptime history. A device that is on but cannot reach the server counts as down.';

const fmtPct = (v: number | null | undefined): string => (v === null || v === undefined ? 'n/a' : `${v}%`);
const fmtDate = (iso: string | null): string => {
  if (!iso) return 'never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'never' : d.toLocaleString();
};

const HealthChip: React.FC<{ status: HealthStatus }> = ({ status }) => (
  <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold uppercase ${HEALTH_CHIP[status]}`}>{status}</span>
);

const Stat: React.FC<{ label: string; value: React.ReactNode; title?: string }> = ({ label, value, title }) => (
  <div title={title}>
    <div className={`text-xs ${themeClasses.text.tertiary}`}>{label}</div>
    <div className={`text-base font-semibold ${themeClasses.text.primary}`}>{value}</div>
  </div>
);

const SummaryCard: React.FC<{ biz: FleetBusiness; windowDays: number }> = ({ biz, windowDays }) => {
  const s = biz.summary;
  const a = s.open_alerts;
  return (
    <div data-testid="fleet-summary-card" className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={`text-lg font-semibold ${themeClasses.text.primary}`}>{biz.business_name}</h3>
        <div className="flex gap-1">
          <span className={`px-2 py-0.5 rounded-full text-xs ${HEALTH_CHIP.green}`}>{s.health.green} green</span>
          <span className={`px-2 py-0.5 rounded-full text-xs ${HEALTH_CHIP.amber}`}>{s.health.amber} amber</span>
          <span className={`px-2 py-0.5 rounded-full text-xs ${HEALTH_CHIP.red}`}>{s.health.red} red</span>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        <Stat label="Devices" value={s.device_count} />
        <Stat label="Online now" value={s.last_seen.online} />
        <Stat
          label={`Open alerts (last ${windowDays} days)`}
          value={`${a.total} (${a.critical} crit, ${a.warning} warn, ${a.high} high, ${a.medium} med, ${a.low} low)`}
        />
        <Stat
          label="Patch compliance"
          value={fmtPct(s.patch_compliance.percent_no_pending_patches)}
          title={`${s.patch_compliance.devices_assessed} assessed, ${s.patch_compliance.devices_not_assessed} not yet reporting; security-clean: ${fmtPct(s.patch_compliance.percent_no_security_patches_pending)}`}
        />
        <Stat label="Antivirus issues" value={s.devices_av_off} />
        <Stat label="Firewall issues" value={s.devices_firewall_off} />
        <Stat label="Disk warnings" value={s.devices_disk_warning} />
        <Stat label="Backup issues" value={s.devices_backup_issues} />
        <Stat label="OS end of life" value={s.devices_os_end_of_life} />
        <Stat label="Uptime (estimate)" value={fmtPct(s.uptime.percent)} title={UPTIME_NOTE} />
      </div>
    </div>
  );
};

const alertText = (d: FleetDevice): string => {
  const a = d.open_alerts;
  const parts = [
    a.critical ? `${a.critical} crit` : '',
    a.warning ? `${a.warning} warn` : '',
    a.high ? `${a.high} high` : '',
    a.medium ? `${a.medium} med` : '',
    a.low ? `${a.low} low` : ''
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : '0';
};

const Reasons: React.FC<{ d: FleetDevice }> = ({ d }) =>
  d.health.reasons.length === 0 ? (
    <span className={themeClasses.text.muted}>No issues</span>
  ) : (
    <ul className="list-disc pl-4 space-y-0.5">
      {d.health.reasons.map((r) => (
        <li key={r.code} className={r.severity === 'red' ? themeClasses.text.error : themeClasses.text.warning}>{r.message}</li>
      ))}
    </ul>
  );

const deviceName = (d: FleetDevice): string => d.device_name || d.hostname || d.id;

const DeviceTable: React.FC<{ devices: FleetDevice[] }> = ({ devices }) => (
  <>
    {/* md and up: table */}
    <div className="hidden md:block overflow-x-auto">
      <table className="min-w-full text-sm" data-testid="fleet-device-table">
        <thead>
          <tr className={`text-left ${themeClasses.text.tertiary} border-b ${themeClasses.border.primary}`}>
            <th className="py-2 pr-3">Device</th>
            <th className="py-2 pr-3">Health</th>
            <th className="py-2 pr-3">Why</th>
            <th className="py-2 pr-3">Last seen</th>
            <th className="py-2 pr-3">Open alerts</th>
            <th className="py-2 pr-3">Patches</th>
            <th className="py-2 pr-3">Disk</th>
            <th className="py-2 pr-3" title={UPTIME_NOTE}>Uptime (est.)</th>
          </tr>
        </thead>
        <tbody>
          {devices.map((d) => (
            <tr key={d.id} className={`align-top border-b ${themeClasses.border.primary} ${themeClasses.text.secondary}`}>
              <td className={`py-2 pr-3 font-medium ${themeClasses.text.primary}`}>
                {deviceName(d)}
                <div className={`text-xs font-normal ${themeClasses.text.tertiary}`}>{[d.os_type, d.os_version].filter(Boolean).join(' ')}</div>
              </td>
              <td className="py-2 pr-3"><HealthChip status={d.health.status} /></td>
              <td className="py-2 pr-3"><Reasons d={d} /></td>
              <td className="py-2 pr-3">{fmtDate(d.last_heartbeat)}</td>
              <td className="py-2 pr-3">{alertText(d)}</td>
              <td className="py-2 pr-3">{d.patches_available} ({d.security_patches_available} security)</td>
              <td className="py-2 pr-3">{d.disk_percent === null ? 'n/a' : `${Math.round(d.disk_percent)}%`}</td>
              <td className="py-2 pr-3" title={UPTIME_NOTE}>{fmtPct(d.uptime.percent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {/* below md (375px): stacked cards */}
    <div className="md:hidden space-y-3" data-testid="fleet-device-cards">
      {devices.map((d) => (
        <div key={d.id} className={`border ${themeClasses.border.primary} rounded-md p-3 space-y-2`}>
          <div className="flex items-start justify-between gap-2">
            <div className={`font-medium break-words min-w-0 ${themeClasses.text.primary}`}>{deviceName(d)}</div>
            <HealthChip status={d.health.status} />
          </div>
          <div className="text-sm"><Reasons d={d} /></div>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <Stat label="Last seen" value={fmtDate(d.last_heartbeat)} />
            <Stat label="Open alerts" value={alertText(d)} />
            <Stat label="Patches" value={`${d.patches_available} (${d.security_patches_available} sec)`} />
            <Stat label="Disk" value={d.disk_percent === null ? 'n/a' : `${Math.round(d.disk_percent)}%`} />
            <Stat label="Uptime (est.)" value={fmtPct(d.uptime.percent)} title={UPTIME_NOTE} />
          </div>
        </div>
      ))}
    </div>
  </>
);

// The router passes legacy dashboard props to this view; the fleet report does not use them.
const AdminReports: React.FC<Record<string, unknown>> = () => {
  const { checkPermission } = usePermission();
  const canView = checkPermission(PERMISSION);

  const [businessId, setBusinessId] = useState('');
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<FleetReport | null>(null);
  const [options, setOptions] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const data = await fleetReportService.get({ businessId: businessId || undefined, days });
      if (mine !== seq.current) return;
      setReport(data);
      // Business choices come from an unfiltered load so the list never collapses to one entry.
      if (!businessId) setOptions(data.businesses.map((b) => ({ id: b.business_id, name: b.business_name })));
    } catch (e) {
      if (mine !== seq.current) return;
      setError(e instanceof Error ? e.message : 'Failed to load fleet report');
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [businessId, days]);

  useEffect(() => { if (canView) load(); }, [canView, load]);

  const onExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const blob = await fleetReportService.exportCsv({ businessId: businessId || undefined, days });
      downloadBlob(blob, 'fleet-report.csv');
    } catch (e) {
      setExportError(e instanceof Error ? e.message : 'CSV export failed');
    } finally {
      setExporting(false);
    }
  };

  if (!canView) {
    return (
      <div role="alert" className={`${themeClasses.bg.card} rounded-lg p-6 ${themeClasses.text.secondary}`}>
        You do not have permission to view fleet reports.
      </div>
    );
  }

  const windowDays = report?.open_alerts_window_days ?? 30;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className={`text-2xl sm:text-3xl font-bold flex items-center gap-2 ${themeClasses.text.primary}`}>
          <BarChart3 className="w-7 h-7" aria-hidden="true" /> Fleet Health Report
        </h1>
        <div className="flex gap-2">
          <button type="button" className={BTN_SECONDARY} onClick={load} disabled={loading}>
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Refresh
          </button>
          <button type="button" className={BTN_PRIMARY} onClick={onExport} disabled={exporting || loading}>
            <Download className="w-4 h-4" aria-hidden="true" /> {exporting ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>
      </div>

      <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 gap-3`}>
        <label className={`block text-sm ${themeClasses.text.secondary}`}>
          Business
          <select className={`${INPUT} mt-1`} value={businessId} onChange={(e) => setBusinessId(e.target.value)}>
            <option value="">All businesses</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        <label className={`block text-sm ${themeClasses.text.secondary}`}>
          Period
          <select className={`${INPUT} mt-1`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {DAY_OPTIONS.map((d) => <option key={d} value={d}>{`Last ${d} days`}</option>)}
          </select>
        </label>
      </div>

      <p className={`text-xs ${themeClasses.text.tertiary}`}>
        Uptime is an ESTIMATE based on agent health-sample gaps, not a measured history. Open alerts only count alerts
        triggered in the last {windowDays} days. Patch compliance covers devices that have reported health data.
        {report ? ` Generated ${fmtDate(report.generated_at)}.` : ''}
      </p>

      {error && <div role="alert" className={`rounded-md p-3 text-sm ${themeClasses.text.error} border ${themeClasses.border.error}`}>{error}</div>}
      {exportError && <div role="alert" className={`rounded-md p-3 text-sm ${themeClasses.text.error} border ${themeClasses.border.error}`}>{exportError}</div>}
      {loading && <div role="status" className={themeClasses.text.secondary}>Loading fleet report...</div>}

      {!loading && !error && report && report.businesses.length === 0 && (
        <div className={`${themeClasses.bg.card} rounded-lg p-6 ${themeClasses.text.secondary}`}>No monitored devices found for this selection.</div>
      )}

      {!loading && report && report.businesses.map((biz) => (
        <section key={biz.business_id} className="space-y-3">
          <SummaryCard biz={biz} windowDays={windowDays} />
          <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4`}>
            <DeviceTable devices={biz.devices} />
          </div>
        </section>
      ))}

      <MonthlyReportsPanel />
    </div>
  );
};

export default AdminReports;
