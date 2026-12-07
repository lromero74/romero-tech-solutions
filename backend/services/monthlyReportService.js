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
// Email localisation. Same DB keys the client dashboard uses (t_translations; see migration 104), loaded by
// monthlyReportDelivery per recipient language. A translator maps (key, params, englishFallback) -> string, so
// with no dictionary (English, admin preview, tests) the output is exactly the built-in English.
// ---------------------------------------------------------------------------
/** key_path LIKE patterns of every translation the monthly email can use. */
export const EMAIL_KEY_PATTERNS = ['client.devices.reason.%', 'client.devices.status.%', 'client.monthlyReport.%', 'email.monthlyReport.%'];

export const makeTranslator = (dict = {}) => (key, params = {}, fallback = key) => {
  const tpl = typeof dict[key] === 'string' && dict[key] !== '' ? dict[key] : fallback;
  return Object.keys(params).reduce((out, k) => out.split(`{{${k}}}`).join(String(params[k])).split(`{${k}}`).join(String(params[k])), tpl);
};
const ENGLISH = makeTranslator();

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
/** Closed list of recommended-action codes: the reason codes with an ACTIONS entry, plus 'default'. Keys: client.monthlyReport.action.<code>. */
export const ACTION_CODES = [...Object.keys(ACTIONS), 'default'];
/** Closed list of what_we_did codes with their params. Keys: client.monthlyReport.did.<code>. */
export const WHAT_WE_DID_CODES = { alertsResolved: ['count'], requestsCompleted: ['count'], requestsOpened: ['count'] };
export const englishActionFor = (code) => ACTIONS[code] || DEFAULT_ACTION;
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
    // Structured twins of reasons/recommended_actions so clients/emails can render them in the viewer's language.
    reason_items: d.health.reasons.map((r) => ({ severity: r.severity, code: r.code, params: r.params || {}, message: r.message })),
    recommended_actions: [...new Set(d.health.reasons.map((r) => ACTIONS[r.code] || DEFAULT_ACTION))],
    recommended_action_codes: [...new Set(d.health.reasons.map((r) => (ACTIONS[r.code] ? r.code : 'default')))]
  }));

  const what_we_did = [];
  const what_we_did_items = [];
  const did = (code, count, message) => { what_we_did.push(message); what_we_did_items.push({ code, params: { count }, message }); };
  if (alertsResolved > 0) {
    did('alertsResolved', alertsResolved, `Resolved ${alertsResolved} monitoring alert${alertsResolved === 1 ? '' : 's'} on your devices.`);
  }
  const completed = num(opts.completedRequestsCount);
  if (completed > 0) did('requestsCompleted', completed, `Completed ${completed} service request${completed === 1 ? '' : 's'} for your business.`);
  const opened = num(opts.openedTicketsCount);
  if (opened > 0) did('requestsOpened', opened, `Handled ${opened} new service request${opened === 1 ? '' : 's'} from your team.`);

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
    what_we_did,
    what_we_did_items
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

export const reportSubject = (report, t = ENGLISH) =>
  `${t('email.monthlyReport.subject', {}, 'Your monthly IT health report')}${report.period.label ? ` - ${report.period.label}` : ''}`;

// Localised views of the report's structured items (fall back to the English strings on older/foreign shapes).
const headlineOf = (report, t) => t(`client.monthlyReport.headline.${report.headline.status}`, {}, report.headline.text);
const reasonsOf = (d, t) => (Array.isArray(d.reason_items)
  ? d.reason_items.map((r) => t(`client.devices.reason.${r.code}`, r.params || {}, r.message)) : d.reasons);
const actionsOf = (d, t) => (Array.isArray(d.recommended_action_codes)
  ? d.recommended_action_codes.map((c) => t(`client.monthlyReport.action.${c}`, {}, englishActionFor(c))) : d.recommended_actions);
const didOf = (report, t) => (Array.isArray(report.what_we_did_items)
  ? report.what_we_did_items.map((w) => t(`client.monthlyReport.did.${w.code}`, w.params || {}, w.message)) : report.what_we_did);
const statusWord = (status, t) => (STATUS_WORD[status] ? t(`client.devices.status.${status}`, {}, STATUS_WORD[status]) : status);

/**
 * @param t translator from makeTranslator(dict); omitted = built-in English
 * @param lang BCP-47 primary tag for <html lang>; only 'en'/'es' are produced today
 */
export const renderReportHtml = (report, t = ENGLISH, lang = 'en') => {
  const e = escapeHtml;
  const status = report.headline.status;
  const L = (key, fallback, params) => t(key, params || {}, fallback);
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
            <td style="padding:4px 8px;${FONT}font-size:14px;color:#374151;">${e(L(`client.monthlyReport.severity.${s}`, SEVERITY_LABEL[s]))}</td>
            <td align="right" style="padding:4px 8px;${FONT}font-size:14px;color:#374151;">${e(report.alerts.by_severity[s].triggered)}</td>
            <td align="right" style="padding:4px 8px;${FONT}font-size:14px;color:#374151;">${e(report.alerts.by_severity[s].resolved)}</td>
          </tr>`).join('');

  const alertsBlock = report.alerts.triggered > 0 ? `
      <tr><td style="padding:16px 8px 4px;${FONT}font-size:16px;font-weight:bold;color:#111827;">${e(L('client.monthlyReport.alerts', 'Alerts this month'))}</td></tr>
      <tr><td style="padding:0 8px;${FONT}font-size:14px;color:#374151;">
        ${e(L('email.monthlyReport.alertsRaised', `${report.alerts.triggered} alert${report.alerts.triggered === 1 ? '' : 's'} raised, ${report.alerts.resolved} resolved.`, { raised: report.alerts.triggered, resolved: report.alerts.resolved }))}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px;">
          <tr>
            <th align="left" style="padding:4px 8px;${FONT}font-size:12px;color:#6b7280;">${e(L('email.monthlyReport.colSeverity', 'Severity'))}</th>
            <th align="right" style="padding:4px 8px;${FONT}font-size:12px;color:#6b7280;">${e(L('email.monthlyReport.colRaised', 'Raised'))}</th>
            <th align="right" style="padding:4px 8px;${FONT}font-size:12px;color:#6b7280;">${e(L('email.monthlyReport.colResolved', 'Resolved'))}</th>
          </tr>${sevRows}
        </table>
      </td></tr>` : `
      <tr><td style="padding:16px 8px 4px;${FONT}font-size:16px;font-weight:bold;color:#111827;">${e(L('client.monthlyReport.alerts', 'Alerts this month'))}</td></tr>
      <tr><td style="padding:0 8px;${FONT}font-size:14px;color:#374151;">${e(L('client.monthlyReport.alertsNone', 'No alerts were raised on your devices.'))}</td></tr>`;

  const attention = report.needs_attention.map((d) => `
          <tr><td style="padding:10px 8px;border-top:1px solid #e5e7eb;${FONT}font-size:14px;color:#374151;">
            <span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;background:${STATUS_BG[d.status]};color:${STATUS_COLOR[d.status]};">${e(statusWord(d.status, t))}</span>
            <strong style="color:#111827;">${e(d.name)}</strong>
            <ul style="margin:6px 0 0 18px;padding:0;">${reasonsOf(d, t).map((r) => `<li>${e(r)}</li>`).join('')}</ul>
            <div style="margin-top:6px;"><strong>${e(L('client.monthlyReport.recommended', 'Recommended'))}:</strong> ${actionsOf(d, t).map((a) => e(a)).join(' ')}</div>
          </td></tr>`).join('');
  const more = report.needs_attention_total - report.needs_attention.length;
  const attentionBlock = report.needs_attention.length ? `
      <tr><td style="padding:16px 8px 4px;${FONT}font-size:16px;font-weight:bold;color:#111827;">${e(L('client.monthlyReport.attention', 'Devices needing attention'))}</td></tr>
      <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${attention}</table></td></tr>${more > 0 ? `
      <tr><td style="padding:8px;${FONT}font-size:13px;color:#6b7280;">${e(L('email.monthlyReport.more', `...and ${more} more.`, { count: more }))}</td></tr>` : ''}` : '';

  const didBlock = report.what_we_did.length ? `
      <tr><td style="padding:16px 8px 4px;${FONT}font-size:16px;font-weight:bold;color:#111827;">${e(L('client.monthlyReport.didForYou', 'What we did for you'))}</td></tr>
      <tr><td style="padding:0 8px;${FONT}font-size:14px;color:#374151;"><ul style="margin:0 0 0 18px;padding:0;">${didOf(report, t).map((w) => `<li>${e(w)}</li>`).join('')}</ul></td></tr>` : '';

  return `<!DOCTYPE html>
<html lang="${e(lang)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(reportSubject(report, t))}</title></head>
<body style="margin:0;padding:0;background:#f9fafb;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;">
  <tr><td align="center" style="padding:16px;">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;">
      <tr><td style="padding:20px 16px 8px;${FONT}">
        <div style="font-size:12px;color:#6b7280;">Romero Tech Solutions</div>
        <div style="font-size:22px;font-weight:bold;color:#111827;">${e(L('email.monthlyReport.title', 'Monthly IT health report'))}</div>
        <div style="font-size:14px;color:#374151;">${e(report.business_name)}${report.period.label ? ` &middot; ${e(report.period.label)}` : ''}</div>
      </td></tr>
      <tr><td style="padding:8px 16px;">
        <div style="padding:12px;border-radius:6px;background:${STATUS_BG[status]};color:${STATUS_COLOR[status]};${FONT}font-size:16px;font-weight:bold;">${e(headlineOf(report, t))}</div>
      </td></tr>
      <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        ${stat(L('client.monthlyReport.devices', 'Devices monitored'), String(report.devices_monitored))}
        ${stat(L('client.monthlyReport.uptime', 'Uptime (estimate)'), fmtPct(report.uptime.percent), L('email.monthlyReport.uptimeNote', 'Based on how often devices check in'))}
        ${stat(L('client.monthlyReport.patches', 'Up to date with updates'), fmtPct(report.patch_compliance.percent), L('email.monthlyReport.assessed', `${report.patch_compliance.devices_assessed} device(s) assessed`, { count: report.patch_compliance.devices_assessed }))}
      </tr></table></td></tr>${alertsBlock}${attentionBlock}${didBlock}
      <tr><td style="padding:16px;${FONT}font-size:11px;color:#6b7280;border-top:1px solid #e5e7eb;">
        ${e(L('email.monthlyReport.footerHtml', `Uptime is an estimate derived from how often your devices reported in, not a measured guarantee. Device health and update status are as of ${report.generated_at.slice(0, 10)}.`, { date: report.generated_at.slice(0, 10) }))}
        ${e(L('email.monthlyReport.optOut', 'To stop receiving this monthly report, reply to this email and we will turn it off.'))}
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
};

export const renderReportText = (report, t = ENGLISH) => {
  const L = (key, fallback, params) => t(key, params || {}, fallback);
  const lines = [
    `Romero Tech Solutions - ${L('email.monthlyReport.title', 'Monthly IT health report')}`,
    `${report.business_name}${report.period.label ? ` - ${report.period.label}` : ''}`,
    '',
    headlineOf(report, t),
    '',
    `${L('client.monthlyReport.devices', 'Devices monitored')}: ${report.devices_monitored}`,
    `${L('email.monthlyReport.textUptime', 'Uptime (estimate, based on how often devices check in)')}: ${fmtPct(report.uptime.percent)}`,
    `${L('email.monthlyReport.textPatches', 'Devices with no pending updates')}: ${fmtPct(report.patch_compliance.percent)} (${L('email.monthlyReport.textAssessed', `${report.patch_compliance.devices_assessed} assessed`, { count: report.patch_compliance.devices_assessed })})`,
    '',
    L('client.monthlyReport.alerts', 'Alerts this month')
  ];
  if (report.alerts.triggered > 0) {
    lines.push(`  ${L('client.monthlyReport.alertsSummary', `${report.alerts.triggered} raised, ${report.alerts.resolved} resolved`, { raised: report.alerts.triggered, resolved: report.alerts.resolved })}`);
    for (const s of SEVERITIES) {
      const c = report.alerts.by_severity[s];
      if (c.triggered > 0) {
        lines.push(`  - ${L(`client.monthlyReport.severity.${s}`, SEVERITY_LABEL[s])}: ${L('client.monthlyReport.alertsSummary', `${c.triggered} raised, ${c.resolved} resolved`, { raised: c.triggered, resolved: c.resolved })}`);
      }
    }
  } else lines.push(`  ${L('client.monthlyReport.alertsNone', 'No alerts were raised on your devices.')}`);
  if (report.needs_attention.length) {
    lines.push('', L('client.monthlyReport.attention', 'Devices needing attention'));
    for (const d of report.needs_attention) {
      lines.push(`  * ${d.name} (${statusWord(d.status, t)})`);
      for (const r of reasonsOf(d, t)) lines.push(`      - ${r}`);
      lines.push(`      ${L('client.monthlyReport.recommended', 'Recommended')}: ${actionsOf(d, t).join(' ')}`);
    }
    const more = report.needs_attention_total - report.needs_attention.length;
    if (more > 0) lines.push(`  ${L('email.monthlyReport.more', `...and ${more} more.`, { count: more })}`);
  }
  if (report.what_we_did.length) {
    lines.push('', L('client.monthlyReport.didForYou', 'What we did for you'));
    for (const w of didOf(report, t)) lines.push(`  - ${w}`);
  }
  lines.push('', L('email.monthlyReport.footerText', 'Uptime is an estimate, not a measured guarantee.'), L('email.monthlyReport.optOut', 'To stop receiving this monthly report, reply to this email and we will turn it off.'));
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
