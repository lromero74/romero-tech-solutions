/**
 * Monthly client health report (Lane D1): pure builder + email-safe renderers + the period queries.
 *
 * Built on fleetReportService.getFleetReport. No DB access in the pure functions; DB functions take
 * `queryFn(sql, params)` (pg-shaped). Delivery, recipients, claim and scheduling live in
 * monthlyReportDelivery.js.
 *
 * WHAT IS REAL AND WHAT IS NOT
 *  - Alerts: counted from alert_history rows TRIGGERED inside the period (joined to the business's
 *    agent_devices), with how many of those are resolved (resolved_at IS NOT NULL). Not the open snapshot.
 *  - Service requests completed: service_requests with status 'Closed' whose closed_at (set by the admin close flow, routes/admin/serviceRequests/lifecycle.js) falls inside the period for the business.
 *  - Uptime is an ESTIMATE (see fleetReportService header) and is labelled as such everywhere.
 *  - Device health / patch compliance are "as of generation time" (latest metrics), not period averages.
 *  - Nothing else is claimed: if a count is zero or unavailable the line is omitted.
 *
 * Every dynamic value is HTML-escaped in renderReportHtml (single authoritative escaper: utils/htmlEscape.js).
 */
import { escapeHtml } from '../utils/htmlEscape.js';
import { timezoneService } from '../utils/timezoneUtils.js';
import { getFleetReport } from './fleetReportService.js';

const SEVERITIES = ['critical', 'high', 'warning', 'medium', 'low'];
const SEVERITY_LABEL = { critical: 'Critical', high: 'High', warning: 'Warning', medium: 'Medium', low: 'Low' };
const MAX_ATTENTION_DEVICES = 25;

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const isDate = (d) => d instanceof Date && !Number.isNaN(d.getTime());

// ---------------------------------------------------------------------------
// Pacific calendar-month boundaries (DST-correct: no server-local Date methods)
// ---------------------------------------------------------------------------
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad2 = (n) => String(n).padStart(2, '0');

/** Pacific wall-clock {year, month (1-12), day} of a UTC instant. */
export const pacificYmd = (instant) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezoneService.businessTimezone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(instant);
  const get = (t) => Number.parseInt(parts.find((p) => p.type === t).value, 10);
  return { year: get('year'), month: get('month'), day: get('day') };
};

/**
 * Closed Pacific calendar month as UTC instants: [start, end) where end is midnight Pacific on the 1st
 * of the next month. startDate/endDate are Pacific calendar dates (inclusive) for display and the log.
 */
export const pacificMonthPeriod = (year, month) => {
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const startDate = `${year}-${pad2(month)}-01`;
  const nextStartDate = `${nextYear}-${pad2(nextMonth)}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate(); // days in month (pure calendar math, UTC)
  return {
    year,
    month,
    label: `${MONTH_NAMES[month - 1]} ${year}`,
    startDate,
    endDate: `${year}-${pad2(month)}-${pad2(lastDay)}`,
    start: timezoneService.createBusinessDate(startDate, 0),
    end: timezoneService.createBusinessDate(nextStartDate, 0)
  };
};

/** The previous Pacific calendar month relative to `now`. */
export const previousMonthPeriod = (now = new Date()) => {
  const { year, month } = pacificYmd(now);
  return month === 1 ? pacificMonthPeriod(year - 1, 12) : pacificMonthPeriod(year, month - 1);
};

// ---------------------------------------------------------------------------
// Recommended actions (plain language, keyed by fleetReportService reason codes)
// ---------------------------------------------------------------------------
const ACTIONS = {
  never_reported: 'Check that the monitoring app is installed and the computer has internet access.',
  offline_over_24h: 'Power the computer on and connect it to the internet, or let us know if it was retired.',
  offline: 'Check that the computer is turned on and connected to the internet.',
  no_metrics: 'No action needed yet; health data should appear shortly.',
  disk_critical: 'Free up disk space or schedule a storage upgrade soon.',
  disk_warning: 'Free up disk space or plan a storage upgrade.',
  disk_failing: 'Back up important files now and schedule a disk replacement.',
  os_end_of_life: 'Schedule an operating system upgrade or replacement; it no longer receives security fixes.',
  os_eol_soon: 'Plan an operating system upgrade before support ends.',
  security_patches: 'Restart and install pending security updates, or ask us to schedule them.',
  patches_pending: 'Install pending updates at a convenient time, or ask us to schedule them.',
  protection_off: 'Turn on antivirus and the firewall right away; contact us if you need help.',
  antivirus_off: 'Turn on or install antivirus protection; contact us if you need help.',
  antivirus_outdated: 'Let the antivirus update its definitions; contact us if it does not.',
  firewall_off: 'Turn the firewall back on.',
  backup_issues: 'Check the backup; contact us if the problem continues.',
  critical_alert: 'Our team has been alerted; contact us if the problem is affecting your work.',
  open_alerts: 'Our team has been alerted and will follow up if needed.'
};
const DEFAULT_ACTION = 'Contact us and we will take a look.';
const SEVERITY_RANK = { red: 0, amber: 1 };

// ---------------------------------------------------------------------------
// buildMonthlyReport (pure)
// ---------------------------------------------------------------------------
/**
 * @param fleetReport result of getFleetReport scoped to ONE business (businesses[0] is used)
 * @param opts {
 *   businessName, periodStart: Date, periodEnd: Date, periodLabel?: string,
 *   alerts?: Array<{severity, triggered, resolved}>   // period alert counts per severity (real rows)
 *   resolvedAlertsCount?: number                      // overrides the sum of alerts[].resolved
 *   openedTicketsCount?: number, completedRequestsCount?: number,
 *   generatedAt?: Date
 * }
 */
export const buildMonthlyReport = (fleetReport, opts = {}) => {
  const biz = fleetReport?.businesses?.[0];
  const devices = biz?.devices || [];
  const summary = biz?.summary;

  const by_severity = Object.fromEntries(SEVERITIES.map((s) => [s, { triggered: 0, resolved: 0 }]));
  for (const a of opts.alerts || []) {
    if (!by_severity[a.severity]) continue;
    by_severity[a.severity].triggered += num(a.triggered);
    by_severity[a.severity].resolved += num(a.resolved);
  }
  const alertsTriggered = SEVERITIES.reduce((n, s) => n + by_severity[s].triggered, 0);
  const alertsResolvedFromRows = SEVERITIES.reduce((n, s) => n + by_severity[s].resolved, 0);
  const alertsResolved = opts.resolvedAlertsCount !== undefined ? num(opts.resolvedAlertsCount) : alertsResolvedFromRows;

  const health = summary?.health || { green: 0, amber: 0, red: 0 };
  let status = 'none';
  if (devices.length) status = health.red > 0 ? 'red' : health.amber > 0 ? 'amber' : 'green';
  const HEADLINES = {
    green: 'All of your devices are healthy.',
    amber: 'Some of your devices need attention.',
    red: 'Some of your devices need action.',
    none: 'No devices are being monitored yet.'
  };

  const attentionAll = devices
    .filter((d) => d.health.status !== 'green')
    .sort((a, b) => SEVERITY_RANK[a.health.status] - SEVERITY_RANK[b.health.status]);
  const needs_attention = attentionAll.slice(0, MAX_ATTENTION_DEVICES).map((d) => ({
    name: d.device_name || d.hostname || 'Unnamed device',
    status: d.health.status,
    reasons: d.health.reasons.map((r) => r.message),
    recommended_actions: [...new Set(d.health.reasons.map((r) => ACTIONS[r.code] || DEFAULT_ACTION))]
  }));

  const what_we_did = [];
  if (alertsResolved > 0) {
    what_we_did.push(`Resolved ${alertsResolved} monitoring alert${alertsResolved === 1 ? '' : 's'} on your devices.`);
  }
  const completed = num(opts.completedRequestsCount);
  if (completed > 0) what_we_did.push(`Completed ${completed} service request${completed === 1 ? '' : 's'} for your business.`);
  const opened = num(opts.openedTicketsCount);
  if (opened > 0) what_we_did.push(`Handled ${opened} new service request${opened === 1 ? '' : 's'} from your team.`);

  const patch = summary?.patch_compliance;
  const uptime = summary?.uptime;
  const periodStart = isDate(opts.periodStart) ? opts.periodStart : null;
  const periodEnd = isDate(opts.periodEnd) ? opts.periodEnd : null;

  return {
    business_name: opts.businessName || biz?.business_name || '',
    period: {
      label: opts.periodLabel || '',
      start: periodStart ? periodStart.toISOString() : null,
      end: periodEnd ? periodEnd.toISOString() : null
    },
    generated_at: (isDate(opts.generatedAt) ? opts.generatedAt : new Date()).toISOString(),
    headline: { status, text: HEADLINES[status] },
    devices_monitored: devices.length,
    health_counts: { green: health.green, amber: health.amber, red: health.red },
    uptime: {
      percent: uptime?.percent ?? null,
      is_estimate: true,
      label: 'Estimated uptime (based on how often your devices checked in)'
    },
    patch_compliance: {
      percent: patch?.percent_no_pending_patches ?? null,
      devices_assessed: patch?.devices_assessed ?? 0,
      label: 'Devices with no pending updates'
    },
    alerts: { triggered: alertsTriggered, resolved: alertsResolved, by_severity },
    needs_attention,
    needs_attention_total: attentionAll.length,
    what_we_did
  };
};

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------
const fmtPct = (v) => (v === null || v === undefined ? 'n/a' : `${Math.round(v * 10) / 10}%`);
const STATUS_COLOR = { green: '#15803d', amber: '#b45309', red: '#b91c1c', none: '#4b5563' };
const STATUS_BG = { green: '#dcfce7', amber: '#fef3c7', red: '#fee2e2', none: '#f3f4f6' };
const STATUS_WORD = { green: 'Healthy', amber: 'Needs attention', red: 'Action needed' };
const FONT = "font-family:Arial,Helvetica,sans-serif;";

export const reportSubject = (report) => `Your monthly IT health report${report.period.label ? ` - ${report.period.label}` : ''}`;

export const renderReportHtml = (report) => {
  const e = escapeHtml;
  const status = report.headline.status;
  const stat = (label, value, note) => `
        <td width="33%" valign="top" style="padding:8px;${FONT}">
          <div style="border:1px solid #e5e7eb;border-radius:6px;padding:12px;">
            <div style="font-size:12px;color:#6b7280;">${e(label)}</div>
            <div style="font-size:24px;font-weight:bold;color:#111827;">${e(value)}</div>
            ${note ? `<div style="font-size:11px;color:#6b7280;">${e(note)}</div>` : ''}
          </div>
        </td>`;

  const sevRows = SEVERITIES.filter((s) => report.alerts.by_severity[s].triggered > 0).map((s) => `
          <tr>
            <td style="padding:4px 8px;${FONT}font-size:14px;color:#374151;">${e(SEVERITY_LABEL[s])}</td>
            <td align="right" style="padding:4px 8px;${FONT}font-size:14px;color:#374151;">${e(report.alerts.by_severity[s].triggered)}</td>
            <td align="right" style="padding:4px 8px;${FONT}font-size:14px;color:#374151;">${e(report.alerts.by_severity[s].resolved)}</td>
          </tr>`).join('');

  const alertsBlock = report.alerts.triggered > 0 ? `
      <tr><td style="padding:16px 8px 4px;${FONT}font-size:16px;font-weight:bold;color:#111827;">Alerts this month</td></tr>
      <tr><td style="padding:0 8px;${FONT}font-size:14px;color:#374151;">
        ${e(report.alerts.triggered)} alert${report.alerts.triggered === 1 ? '' : 's'} raised, ${e(report.alerts.resolved)} resolved.
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;">
          <tr>
            <th align="left" style="padding:4px 8px;${FONT}font-size:12px;color:#6b7280;">Severity</th>
            <th align="right" style="padding:4px 8px;${FONT}font-size:12px;color:#6b7280;">Raised</th>
            <th align="right" style="padding:4px 8px;${FONT}font-size:12px;color:#6b7280;">Resolved</th>
          </tr>${sevRows}
        </table>
      </td></tr>` : `
      <tr><td style="padding:16px 8px 4px;${FONT}font-size:16px;font-weight:bold;color:#111827;">Alerts this month</td></tr>
      <tr><td style="padding:0 8px;${FONT}font-size:14px;color:#374151;">No alerts were raised on your devices.</td></tr>`;

  const attention = report.needs_attention.map((d) => `
          <tr><td style="padding:10px 8px;border-top:1px solid #e5e7eb;${FONT}font-size:14px;color:#374151;">
            <span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;background:${STATUS_BG[d.status]};color:${STATUS_COLOR[d.status]};">${e(STATUS_WORD[d.status] || d.status)}</span>
            <strong style="color:#111827;">${e(d.name)}</strong>
            <ul style="margin:6px 0 0 18px;padding:0;">${d.reasons.map((r) => `<li>${e(r)}</li>`).join('')}</ul>
            <div style="margin-top:6px;"><strong>Recommended:</strong> ${d.recommended_actions.map((a) => e(a)).join(' ')}</div>
          </td></tr>`).join('');
  const more = report.needs_attention_total - report.needs_attention.length;
  const attentionBlock = report.needs_attention.length ? `
      <tr><td style="padding:16px 8px 4px;${FONT}font-size:16px;font-weight:bold;color:#111827;">Devices needing attention</td></tr>
      <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${attention}</table></td></tr>${more > 0 ? `
      <tr><td style="padding:8px;${FONT}font-size:13px;color:#6b7280;">...and ${e(more)} more.</td></tr>` : ''}` : '';

  const didBlock = report.what_we_did.length ? `
      <tr><td style="padding:16px 8px 4px;${FONT}font-size:16px;font-weight:bold;color:#111827;">What we did for you</td></tr>
      <tr><td style="padding:0 8px;${FONT}font-size:14px;color:#374151;"><ul style="margin:0 0 0 18px;padding:0;">${report.what_we_did.map((w) => `<li>${e(w)}</li>`).join('')}</ul></td></tr>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(reportSubject(report))}</title></head>
<body style="margin:0;padding:0;background:#f9fafb;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;">
  <tr><td align="center" style="padding:16px;">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;">
      <tr><td style="padding:20px 16px 8px;${FONT}">
        <div style="font-size:12px;color:#6b7280;">Romero Tech Solutions</div>
        <div style="font-size:22px;font-weight:bold;color:#111827;">Monthly IT health report</div>
        <div style="font-size:14px;color:#374151;">${e(report.business_name)}${report.period.label ? ` &middot; ${e(report.period.label)}` : ''}</div>
      </td></tr>
      <tr><td style="padding:8px 16px;">
        <div style="padding:12px;border-radius:6px;background:${STATUS_BG[status]};color:${STATUS_COLOR[status]};${FONT}font-size:16px;font-weight:bold;">${e(report.headline.text)}</div>
      </td></tr>
      <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        ${stat('Devices monitored', String(report.devices_monitored))}
        ${stat('Uptime (estimate)', fmtPct(report.uptime.percent), 'Based on how often devices check in')}
        ${stat('Up to date with updates', fmtPct(report.patch_compliance.percent), `${report.patch_compliance.devices_assessed} device(s) assessed`)}
      </tr></table></td></tr>${alertsBlock}${attentionBlock}${didBlock}
      <tr><td style="padding:16px;${FONT}font-size:11px;color:#6b7280;border-top:1px solid #e5e7eb;">
        Uptime is an estimate derived from how often your devices reported in, not a measured guarantee. Device health and update status are as of ${e(report.generated_at.slice(0, 10))}.
        To stop receiving this monthly report, reply to this email and we will turn it off.
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
};

export const renderReportText = (report) => {
  const lines = [
    'Romero Tech Solutions - Monthly IT health report',
    `${report.business_name}${report.period.label ? ` - ${report.period.label}` : ''}`,
    '',
    report.headline.text,
    '',
    `Devices monitored: ${report.devices_monitored}`,
    `Uptime (estimate, based on how often devices check in): ${fmtPct(report.uptime.percent)}`,
    `Devices with no pending updates: ${fmtPct(report.patch_compliance.percent)} (${report.patch_compliance.devices_assessed} assessed)`,
    '',
    'Alerts this month'
  ];
  if (report.alerts.triggered > 0) {
    lines.push(`  ${report.alerts.triggered} raised, ${report.alerts.resolved} resolved`);
    for (const s of SEVERITIES) {
      const c = report.alerts.by_severity[s];
      if (c.triggered > 0) lines.push(`  - ${SEVERITY_LABEL[s]}: ${c.triggered} raised, ${c.resolved} resolved`);
    }
  } else lines.push('  No alerts were raised on your devices.');
  if (report.needs_attention.length) {
    lines.push('', 'Devices needing attention');
    for (const d of report.needs_attention) {
      lines.push(`  * ${d.name} (${STATUS_WORD[d.status] || d.status})`);
      for (const r of d.reasons) lines.push(`      - ${r}`);
      lines.push(`      Recommended: ${d.recommended_actions.join(' ')}`);
    }
    const more = report.needs_attention_total - report.needs_attention.length;
    if (more > 0) lines.push(`  ...and ${more} more.`);
  }
  if (report.what_we_did.length) {
    lines.push('', 'What we did for you');
    for (const w of report.what_we_did) lines.push(`  - ${w}`);
  }
  lines.push('', 'Uptime is an estimate, not a measured guarantee. To stop receiving this monthly report, reply to this email and we will turn it off.');
  return lines.join('\n');
};

// ---------------------------------------------------------------------------
// Period queries (tenant-scoped by business_id)
// ---------------------------------------------------------------------------
export const SQL = {
  // $1 business uuid, $2 period start (incl), $3 period end (excl)
  alerts: `SELECT ah.severity,
            COUNT(*)::int AS triggered,
            COUNT(*) FILTER (WHERE ah.resolved_at IS NOT NULL)::int AS resolved
       FROM alert_history ah
       JOIN agent_devices ad ON ad.id = ah.agent_id
      WHERE ad.business_id = $1::uuid
        AND ah.triggered_at >= $2 AND ah.triggered_at < $3
      GROUP BY ah.severity`,
  // $1 business uuid, $2 start, $3 end. Prod statuses: Submitted, Started, Closed, Cancelled, Acknowledged, Paused (there is no 'Completed').
  completed: `SELECT COUNT(*)::int AS n
       FROM service_requests sr
       JOIN service_request_statuses srs ON srs.id = sr.status_id
      WHERE sr.business_id = $1::uuid AND srs.name = 'Closed'
        AND sr.closed_at >= $2 AND sr.closed_at < $3`,
  // $1 business uuid, $2 start, $3 end
  opened: `SELECT COUNT(*)::int AS n FROM service_requests
      WHERE business_id = $1::uuid AND created_at >= $2 AND created_at < $3`
};

export const fetchPeriodActivity = async (queryFn, businessId, start, end) => {
  const params = [businessId, start, end];
  const [alerts, completed, opened] = await Promise.all([
    queryFn(SQL.alerts, params), queryFn(SQL.completed, params), queryFn(SQL.opened, params)
  ]);
  return {
    alerts: alerts.rows.map((r) => ({ severity: r.severity, triggered: num(r.triggered), resolved: num(r.resolved) })),
    completedRequestsCount: num(completed.rows[0]?.n),
    openedTicketsCount: num(opened.rows[0]?.n)
  };
};

/** Load everything and build the report for ONE business and a closed Pacific month (getReport injectable). */
export const loadMonthlyReport = async (queryFn, businessId, period, { now = new Date(), getReport = getFleetReport } = {}) => {
  const fetchFleet = getReport;
  const fleet = await fetchFleet(queryFn, { businessId, now, periodStart: period.start, periodEnd: period.end });
  const activity = await fetchPeriodActivity(queryFn, businessId, period.start, period.end);
  const businessName = fleet.businesses[0]?.business_name
    || (await queryFn('SELECT business_name FROM businesses WHERE id = $1::uuid', [businessId])).rows[0]?.business_name
    || '';
  return buildMonthlyReport(fleet, {
    businessName, periodStart: period.start, periodEnd: period.end, periodLabel: period.label, generatedAt: now, ...activity
  });
};
