/**
 * Fleet reporting data layer (Lane B1).
 *
 * Pure, unit-testable functions: every DB function takes `queryFn(sql, params)`
 * (returning `{ rows }`, i.e. pg-shaped) and returns plain JSON. Consumers: admin
 * fleet table, client "My devices" page, monthly emailed report.
 *
 * WHAT THE DATA REALLY IS (verified from migrations + routes/agents/registration.js,
 * docs/MSP_AGENT_PLAN.md; there was no DB access when this was written):
 *   - agent_devices: status, last_heartbeat, is_active, soft_delete,
 *     os_type, device_name, hostname, business_id. last_heartbeat is a single
 *     "latest" timestamp, NOT a history. Online/offline is therefore computed here
 *     from last_heartbeat age (same 10 min offline threshold as agentMonitoringService).
 *   - agent_metrics: one row per metric sample (agent default MetricsInterval = 60 s),
 *     with patches_available, security_patches_available, eol_status, antivirus_*,
 *     firewall_enabled, backups_*, disk_*; the latest row per device is the current state.
 *   - alert_history: open alert = resolved_at IS NULL. Severities seen on prod: critical, warning,
 *     medium, low ('high' kept defensively). Prod carries a large backlog of stale open 'low'
 *     alerts, so only alerts that are open AND triggered within the last OPEN_ALERTS_WINDOW_DAYS
 *     (30) days are counted or scored; the report exposes this as `open_alerts_window_days`.
 *
 * UPTIME IS AN ESTIMATE, NOT A MEASUREMENT. There is no online/offline status history table.
 * We estimate availability from agent_metrics sample gaps: the period is cut into 15-minute
 * buckets and a bucket counts as "up" if the device delivered at least one sample whose
 * collected_at falls inside it. uptime% = up buckets / expected buckets, where expected
 * runs from max(period start, device created_at) to now. Known biases (documented, not hidden):
 *   - a device that is on but cannot reach the backend counts as down (it is unmonitored);
 *   - samples buffered by the agent and delivered late keep their collected_at, so short
 *     outages can look like uptime;
 *   - if raw agent_metrics rows are ever pruned inside the period, uptime is understated.
 *
 * Tenant safety: every query that takes a business is filtered by `ad.business_id` and the
 * per-device follow-up queries (alerts, uptime) are keyed by the ids of already-scoped devices.
 */

export const OFFLINE_THRESHOLD_MINUTES = 10; // mirrors services/agentMonitoringService.js
export const UPTIME_BUCKET_SECONDS = 15 * 60;
export const DEFAULT_PERIOD_DAYS = 30;
export const MAX_PERIOD_DAYS = 90;
export const DISK_WARN_PERCENT = 85;
export const DISK_CRIT_PERCENT = 95;
export const STALE_RED_HOURS = 24;
export const OPEN_ALERTS_WINDOW_DAYS = 30; // only open alerts triggered within this window count (stale-backlog guard)
// Firewall state is only scored on OSes where the agent reliably reports it; elsewhere false is just 'unreported'.
export const FIREWALL_SCORED_OS = ['windows', 'macos', 'darwin'];

const MS_MIN = 60 * 1000;
const MS_HOUR = 60 * MS_MIN;
const MS_DAY = 24 * MS_HOUR;

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

export const clampDays = (days) => {
  const d = Number.parseInt(days, 10);
  if (!Number.isFinite(d) || d < 1) return DEFAULT_PERIOD_DAYS;
  return Math.min(d, MAX_PERIOD_DAYS);
};

// ---------------------------------------------------------------------------
// Last-seen bucket (pure)
// ---------------------------------------------------------------------------
/** 'online' | 'recent' (<24h) | 'days' (1-7d) | 'stale' (>7d) | 'never' */
export const lastSeenBucket = (lastHeartbeat, now = new Date()) => {
  if (!lastHeartbeat) return 'never';
  const age = now.getTime() - new Date(lastHeartbeat).getTime();
  if (!Number.isFinite(age)) return 'never';
  if (age < OFFLINE_THRESHOLD_MINUTES * MS_MIN) return 'online';
  if (age < MS_DAY) return 'recent';
  if (age < 7 * MS_DAY) return 'days';
  return 'stale';
};

// ---------------------------------------------------------------------------
// Per-device health score (pure, deterministic)
// ---------------------------------------------------------------------------
/**
 * Closed list of health-reason codes scoreDevice can emit, with the params each carries. Every code has en+es
 * translation keys `client.devices.reason.<code>` in migration 104 (a test keeps this list, scoreDevice and the
 * migration in step). Params are interpolated as {{name}} by the client t() helper and the monthly email.
 */
export const HEALTH_REASON_CODES = {
  never_reported: [], offline_over_24h: [], offline: [], no_metrics: [],
  disk_critical: ['percent'], disk_warning: ['percent'], disk_failing: [],
  os_end_of_life: [], os_eol_soon: [],
  security_patches: ['count'], patches_pending: ['count'],
  protection_off: [], antivirus_off: [], firewall_off: [], antivirus_outdated: [], backup_issues: [],
  critical_alert: ['count'], open_alerts: ['count']
};

/**
 * RULES (first match of a severity decides nothing by itself: the device's status is the worst
 * severity among all reasons; green = no reasons).
 *
 * RED
 *   never_reported        no heartbeat ever
 *   offline_over_24h      last heartbeat older than 24 h
 *   disk_critical         disk_percent >= 95
 *   disk_failing          disk_failures_predicted > 0, or disk_health_status contains 'fail' / 'critical'
 *   os_end_of_life        eol_status 'eol'
 *   critical_alert        >= 1 open critical alert
 *   protection_off        antivirus not enabled AND firewall off (both Windows only)
 * AMBER
 *   offline               last heartbeat 10 min .. 24 h old
 *   disk_warning          85 <= disk_percent < 95
 *   security_patches      security_patches_available > 0
 *   patches_pending       patches_available > 0
 *   patch_status_unknown  latest patch scan explicitly failed (never clean)
 *   os_eol_soon           eol_status 'approaching_eol' or 'security_only'
 *   antivirus_off         antivirus not enabled (Windows only; other OSes do not report AV reliably)
 *   antivirus_outdated    antivirus enabled but not up to date (Windows only)
 *   firewall_off          firewall_enabled false (Windows/macOS only, see FIREWALL_SCORED_OS)
 *   backup_issues         backups_with_issues > 0
 *   open_alerts           >= 1 open high or warning alert (medium/low alone do not change the color)
 * A device with no metric sample yet but a recent heartbeat gets amber 'no_metrics'.
 * Messages are client-safe (no internal notes).
 */
export const scoreDevice = (device, openAlerts = {}, now = new Date()) => {
  const reasons = [];
  // params: primitives only (numbers/strings) that the client/email interpolate into the translated message.
  const add = (severity, code, message, params = {}) => reasons.push({ severity, code, params, message });
  const seen = lastSeenBucket(device.last_heartbeat, now);

  if (seen === 'never') add('red', 'never_reported', 'The device has never reported in');
  else if (seen === 'days' || seen === 'stale'
    || now.getTime() - new Date(device.last_heartbeat).getTime() >= STALE_RED_HOURS * MS_HOUR) {
    add('red', 'offline_over_24h', 'The device has been offline for more than 24 hours');
  } else if (seen === 'recent') add('amber', 'offline', 'The device is currently offline');

  const hasMetrics = device.metric_collected_at != null;
  if (!hasMetrics) {
    if (seen === 'online') add('amber', 'no_metrics', 'No health data received yet');
  } else {
    const disk = device.disk_percent == null ? null : num(device.disk_percent);
    if (disk !== null && disk >= DISK_CRIT_PERCENT) add('red', 'disk_critical', `Disk is ${Math.round(disk)}% full`, { percent: Math.round(disk) });
    else if (disk !== null && disk >= DISK_WARN_PERCENT) add('amber', 'disk_warning', `Disk is ${Math.round(disk)}% full`, { percent: Math.round(disk) });

    const dh = String(device.disk_health_status || '').toLowerCase();
    if (num(device.disk_failures_predicted) > 0 || dh.includes('fail') || dh.includes('critical')) {
      add('red', 'disk_failing', 'The disk reports it may be failing');
    }

    const eol = String(device.eol_status || '').toLowerCase();
    if (eol === 'eol') add('red', 'os_end_of_life', 'The operating system is past end of life');
    else if (eol === 'approaching_eol' || eol === 'security_only') add('amber', 'os_eol_soon', 'The operating system is near or at end of support');

    if (num(device.security_patches_available) > 0) add('amber', 'security_patches', `${num(device.security_patches_available)} security update(s) pending`, { count: num(device.security_patches_available) });
    else if (num(device.patches_available) > 0) add('amber', 'patches_pending', `${num(device.patches_available)} update(s) pending`, { count: num(device.patches_available) });
    // Unknown scan: carried last-knowns (or blind zeros) must never score
    // as clean. Explicit false only — legacy rows without the flag keep
    // the historical trust-the-values behavior.
    if (device.patch_scan_ok === false) add('amber', 'patch_status_unknown', 'Patch scan status unknown — last scan did not complete');
    // Wedged update service: repeated scanner timeouts mean no scan can
    // succeed until the host is rebooted. Red, not amber — the fix is a
    // reboot, and every hour without one is another failed scan.
    if (device.update_service_stuck === true) add('red', 'update_service_stuck', 'Update service stuck — reboot the device to restore patch scans');

    const isWindows = String(device.os_type || '').toLowerCase() === 'windows';
    const avOff = isWindows && !device.antivirus_enabled;
    const fwOff = FIREWALL_SCORED_OS.includes(String(device.os_type || '').toLowerCase()) && !device.firewall_enabled;
    if (avOff && fwOff) add('red', 'protection_off', 'Antivirus and firewall are both off');
    else {
      if (avOff) add('amber', 'antivirus_off', 'Antivirus is off or not installed');
      if (fwOff) add('amber', 'firewall_off', 'Firewall is off');
    }
    if (isWindows && device.antivirus_enabled && !device.antivirus_up_to_date) add('amber', 'antivirus_outdated', 'Antivirus definitions are out of date');

    if (num(device.backups_with_issues) > 0) add('amber', 'backup_issues', 'A backup reports problems');
  }

  if (num(openAlerts.critical) > 0) add('red', 'critical_alert', `${num(openAlerts.critical)} open critical alert(s)`, { count: num(openAlerts.critical) });
  const amberAlerts = num(openAlerts.high) + num(openAlerts.warning);
  if (amberAlerts > 0) add('amber', 'open_alerts', `${amberAlerts} open warning/high-severity alert(s)`, { count: amberAlerts });

  const status = reasons.some((r) => r.severity === 'red') ? 'red' : reasons.length ? 'amber' : 'green';
  return { status, reasons };
};

// ---------------------------------------------------------------------------
// Uptime (pure math)
// ---------------------------------------------------------------------------
/**
 * @param upBuckets number of distinct 15-min buckets containing >= 1 sample
 * @param windowStart/windowEnd Date: start is already max(periodStart, device created_at)
 * @returns {{ percent:number|null, up_buckets, expected_buckets, estimate:true }}
 */
export const computeUptime = (upBuckets, windowStart, windowEnd) => {
  const span = (new Date(windowEnd).getTime() - new Date(windowStart).getTime()) / 1000;
  const expected = Math.ceil(span / UPTIME_BUCKET_SECONDS);
  if (!Number.isFinite(expected) || expected <= 0) return { percent: null, up_buckets: 0, expected_buckets: 0, estimate: true };
  const up = Math.min(Math.max(0, Math.floor(num(upBuckets))), expected);
  return { percent: Math.round((up / expected) * 1000) / 10, up_buckets: up, expected_buckets: expected, estimate: true };
};

/** Business uptime = bucket-weighted average of its devices (devices with no window excluded). */
export const rollupUptime = (deviceUptimes) => {
  let up = 0; let expected = 0;
  for (const u of deviceUptimes) { if (u && u.expected_buckets > 0) { up += u.up_buckets; expected += u.expected_buckets; } }
  return { percent: expected > 0 ? Math.round((up / expected) * 1000) / 10 : null, up_buckets: up, expected_buckets: expected, estimate: true };
};

// ---------------------------------------------------------------------------
// Patch compliance (pure)
// ---------------------------------------------------------------------------
/** Only devices with at least one metric sample can be judged. Devices whose
 * latest scan explicitly failed (patch_scan_ok === false) are counted
 * separately — their carried zeros must not inflate the clean counts. */
export const computePatchCompliance = (devices) => {
  const judged = devices.filter((d) => d.metric_collected_at != null);
  const unknown = judged.filter((d) => d.patch_scan_ok === false);
  const known = judged.filter((d) => d.patch_scan_ok !== false);
  const noPending = known.filter((d) => num(d.patches_available) === 0).length;
  const noSecurity = known.filter((d) => num(d.security_patches_available) === 0).length;
  return {
    devices_assessed: judged.length,
    devices_not_assessed: devices.length - judged.length,
    devices_patch_scan_unknown: unknown.length,
    devices_no_pending_patches: noPending,
    devices_with_pending_patches: known.length - noPending,
    devices_with_security_patches_pending: known.length - noSecurity,
    percent_no_pending_patches: pct(noPending, known.length),
    percent_no_security_patches_pending: pct(noSecurity, known.length),
    total_pending_patches: known.reduce((s, d) => s + num(d.patches_available), 0),
    total_pending_security_patches: known.reduce((s, d) => s + num(d.security_patches_available), 0)
  };
};

// ---------------------------------------------------------------------------
// Business summary (pure)
// ---------------------------------------------------------------------------
const ALERT_SEVERITIES = ['critical', 'high', 'warning', 'medium', 'low'];
const emptyAlerts = () => ({ critical: 0, high: 0, warning: 0, medium: 0, low: 0, total: 0 });

export const summarizeBusiness = (devices) => {
  const last_seen = { online: 0, recent: 0, days: 0, stale: 0, never: 0 };
  const health = { green: 0, amber: 0, red: 0 };
  const open_alerts = emptyAlerts();
  const s = { av_off: 0, firewall_off: 0, disk_warning: 0, backup_issues: 0, os_end_of_life: 0 };
  for (const d of devices) {
    last_seen[d.last_seen_bucket] += 1;
    health[d.health.status] += 1;
    for (const sev of ALERT_SEVERITIES) { open_alerts[sev] += d.open_alerts[sev]; open_alerts.total += d.open_alerts[sev]; }
    const codes = new Set(d.health.reasons.map((r) => r.code));
    if (codes.has('antivirus_off') || codes.has('protection_off')) s.av_off += 1;
    if (codes.has('firewall_off') || codes.has('protection_off')) s.firewall_off += 1;
    if (codes.has('disk_warning') || codes.has('disk_critical')) s.disk_warning += 1;
    if (codes.has('backup_issues')) s.backup_issues += 1;
    if (codes.has('os_end_of_life')) s.os_end_of_life += 1;
  }
  return {
    device_count: devices.length,
    last_seen,
    health,
    open_alerts,
    devices_av_off: s.av_off,
    devices_firewall_off: s.firewall_off,
    devices_disk_warning: s.disk_warning,
    devices_backup_issues: s.backup_issues,
    devices_os_end_of_life: s.os_end_of_life,
    patch_compliance: computePatchCompliance(devices),
    uptime: rollupUptime(devices.map((d) => d.uptime))
  };
};

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
const DEVICES_SQL = `
  SELECT ad.id, ad.business_id, b.business_name, ad.device_name, ad.hostname, ad.device_type,
         ad.os_type, ad.os_version, ad.agent_version, ad.last_heartbeat, ad.created_at,
         m.collected_at AS metric_collected_at, m.cpu_percent, m.memory_percent, m.disk_percent,
         m.patches_available, m.security_patches_available, m.eol_status, m.days_until_eol,
         m.patch_scan_ok, m.patch_scan_at, m.update_service_stuck,
         m.disk_health_status, m.disk_failures_predicted,
         m.antivirus_installed, m.antivirus_enabled, m.antivirus_up_to_date, m.firewall_enabled,
         m.backups_detected, m.backups_running, m.backups_with_issues
    FROM agent_devices ad
    JOIN businesses b ON b.id = ad.business_id
    LEFT JOIN LATERAL (
      SELECT collected_at, cpu_percent, memory_percent, disk_percent, patches_available,
             security_patches_available, eol_status, days_until_eol, patch_scan_ok, patch_scan_at,
             disk_health_status, disk_failures_predicted, antivirus_installed, antivirus_enabled,
             antivirus_up_to_date, firewall_enabled, backups_detected, backups_running, backups_with_issues
        FROM agent_metrics
       WHERE agent_device_id = ad.id
       ORDER BY collected_at DESC
       LIMIT 1
    ) m ON true
   WHERE ad.soft_delete = false
     AND ad.is_active = true
     AND ($1::uuid IS NULL OR ad.business_id = $1::uuid)
   ORDER BY b.business_name, ad.device_name`;

/** Exported so each statement can be re-run directly against a database ($-params documented per key). */
export const SQL = {
  devices: DEVICES_SQL, // $1 = business uuid or NULL
  alerts: `SELECT agent_id, severity, COUNT(*)::int AS n
       FROM alert_history
      WHERE resolved_at IS NULL AND agent_id = ANY($1::uuid[])
        AND triggered_at >= $2
      GROUP BY agent_id, severity`, // $1 = device ids, $2 = now - OPEN_ALERTS_WINDOW_DAYS
  uptime: `SELECT agent_device_id,
            COUNT(DISTINCT floor(extract(epoch FROM collected_at) / ${UPTIME_BUCKET_SECONDS}))::int AS buckets
       FROM agent_metrics
      WHERE agent_device_id = ANY($1::uuid[]) AND collected_at >= $2 AND collected_at <= $3
      GROUP BY agent_device_id` // $1 = device ids, $2 = from, $3 = to
};

export const fetchFleetDevices = async (queryFn, businessId = null) => {
  const { rows } = await queryFn(SQL.devices, [businessId]);
  return rows;
};

/** Map deviceId -> {critical,high,medium,low}; scoped by the ids of already-scoped devices. */
export const fetchOpenAlertsByDevice = async (queryFn, deviceIds, now = new Date()) => {
  const since = new Date(now.getTime() - OPEN_ALERTS_WINDOW_DAYS * MS_DAY);
  const map = new Map();
  if (!deviceIds.length) return map;
  const { rows } = await queryFn(
    SQL.alerts, [deviceIds, since]);
  for (const r of rows) {
    if (!ALERT_SEVERITIES.includes(r.severity)) continue;
    const cur = map.get(r.agent_id) || { critical: 0, high: 0, warning: 0, medium: 0, low: 0 };
    cur[r.severity] += num(r.n);
    map.set(r.agent_id, cur);
  }
  return map;
};

/** Map deviceId -> distinct 15-min buckets with >= 1 metric sample in [from, to]. */
export const fetchUptimeBuckets = async (queryFn, deviceIds, from, to) => {
  const map = new Map();
  if (!deviceIds.length) return map;
  const { rows } = await queryFn(
    SQL.uptime, [deviceIds, from, to]);
  for (const r of rows) map.set(r.agent_device_id, num(r.buckets));
  return map;
};

// ---------------------------------------------------------------------------
// Report assembly
// ---------------------------------------------------------------------------
const toDeviceRecord = (row, alerts, upBuckets, periodStart, now, periodEnd = now) => {
  const open_alerts = { critical: 0, high: 0, warning: 0, medium: 0, low: 0, ...(alerts || {}) };
  const windowStart = new Date(Math.max(periodStart.getTime(), new Date(row.created_at).getTime() || periodStart.getTime()));
  return {
    id: row.id,
    device_name: row.device_name,
    hostname: row.hostname,
    device_type: row.device_type,
    os_type: row.os_type,
    os_version: row.os_version,
    last_heartbeat: row.last_heartbeat,
    last_seen_bucket: lastSeenBucket(row.last_heartbeat, now),
    metric_collected_at: row.metric_collected_at,
    disk_percent: row.disk_percent == null ? null : num(row.disk_percent),
    patches_available: num(row.patches_available),
    security_patches_available: num(row.security_patches_available),
    patch_scan_ok: row.patch_scan_ok ?? null,
    patch_scan_at: row.patch_scan_at ?? null,
    update_service_stuck: row.update_service_stuck ?? null,
    eol_status: row.eol_status,
    days_until_eol: row.days_until_eol == null ? null : num(row.days_until_eol),
    antivirus_enabled: row.metric_collected_at == null ? null : !!row.antivirus_enabled,
    firewall_enabled: row.metric_collected_at == null ? null : !!row.firewall_enabled,
    backups_with_issues: num(row.backups_with_issues),
    open_alerts,
    health: scoreDevice(row, open_alerts, now),
    uptime: computeUptime(upBuckets || 0, windowStart, periodEnd),
    _raw: row
  };
};

/**
 * Full report. businessId null => all businesses (staff only: callers must have checked RBAC).
 * @returns {{generated_at, period:{days,from,to,uptime_is_estimate:true}, businesses:[{business_id,business_name,summary,devices}]}}
 */
export const getFleetReport = async (queryFn, { businessId = null, days = DEFAULT_PERIOD_DAYS, now = new Date(), periodStart: periodStartOverride = null, periodEnd: periodEndOverride = null } = {}) => {
  // Optional explicit window (monthly report: a closed calendar month). Device state (last seen, latest
  // metrics) is always "as of now"; only the uptime estimate honours the window.
  const hasWindow = periodStartOverride instanceof Date && periodEndOverride instanceof Date
    && periodEndOverride.getTime() > periodStartOverride.getTime();
  const periodEnd = hasWindow ? periodEndOverride : now;
  const periodDays = hasWindow
    ? Math.max(1, Math.round((periodEnd.getTime() - periodStartOverride.getTime()) / MS_DAY))
    : clampDays(days);
  const periodStart = hasWindow ? periodStartOverride : new Date(now.getTime() - periodDays * MS_DAY);
  const rows = await fetchFleetDevices(queryFn, businessId);
  const ids = rows.map((r) => r.id);
  const [alerts, buckets] = await Promise.all([
    fetchOpenAlertsByDevice(queryFn, ids, now),
    fetchUptimeBuckets(queryFn, ids, periodStart, periodEnd)
  ]);
  const byBusiness = new Map();
  for (const row of rows) {
    const dev = toDeviceRecord(row, alerts.get(row.id), buckets.get(row.id), periodStart, now, periodEnd);
    if (!byBusiness.has(row.business_id)) byBusiness.set(row.business_id, { business_id: row.business_id, business_name: row.business_name, devices: [] });
    byBusiness.get(row.business_id).devices.push(dev);
  }
  const businesses = [...byBusiness.values()].map((b) => {
    const summary = summarizeBusiness(b.devices);
    return { ...b, summary, devices: b.devices.map(({ _raw, ...d }) => d) };
  });
  return {
    generated_at: now.toISOString(),
    open_alerts_window_days: OPEN_ALERTS_WINDOW_DAYS,
    period: { days: periodDays, from: periodStart.toISOString(), to: periodEnd.toISOString(), uptime_is_estimate: true },
    businesses
  };
};

/**
 * Client-safe projection of ONE business: whitelist of fields only (no business ids, agent
 * versions, raw metrics, or anything internal). Device names/hostnames are the client's own.
 */
export const toClientView = (report) => {
  const b = report.businesses[0];
  const empty = summarizeBusiness([]);
  return {
    generated_at: report.generated_at,
    open_alerts_window_days: report.open_alerts_window_days,
    period: report.period,
    summary: b ? b.summary : empty,
    devices: (b ? b.devices : []).map((d) => ({
      id: d.id,
      device_name: d.device_name,
      hostname: d.hostname,
      os_type: d.os_type,
      os_version: d.os_version,
      last_heartbeat: d.last_heartbeat,
      last_seen_bucket: d.last_seen_bucket,
      disk_percent: d.disk_percent,
      patches_available: d.patches_available,
      security_patches_available: d.security_patches_available,
      health_status: d.health.status,
      health_reasons: d.health.reasons.map((r) => ({ severity: r.severity, code: r.code, params: r.params || {}, message: r.message })),
      uptime_percent: d.uptime.percent
    }))
  };
};

// ---------------------------------------------------------------------------
// CSV (RFC 4180 quoting + spreadsheet formula-injection guard)
// ---------------------------------------------------------------------------
/**
 * Cells whose first character (after optional whitespace) is = + - @ (or tab/CR, which Excel also
 * treats as a trigger) are prefixed with a single quote so spreadsheets never evaluate them.
 * Genuine negative numbers/numeric values passed as JS numbers are NOT prefixed (they are not strings).
 */
export const escapeCsvCell = (value) => {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const CSV_COLUMNS = [
  'business', 'device', 'hostname', 'os', 'last_seen', 'last_heartbeat', 'health', 'reasons',
  'uptime_percent_est', 'open_alerts', 'pending_patches', 'security_patches', 'disk_percent', 'eol_status'
];

export const buildFleetCsv = (report) => {
  const lines = [CSV_COLUMNS.map(escapeCsvCell).join(',')];
  for (const b of report.businesses) {
    for (const d of b.devices) {
      const alerts = d.open_alerts;
      lines.push([
        b.business_name, d.device_name, d.hostname, `${d.os_type || ''} ${d.os_version || ''}`.trim(), d.last_seen_bucket,
        d.last_heartbeat, d.health.status, d.health.reasons.map((r) => r.message).join('; '),
        d.uptime.percent, alerts.critical + alerts.high + alerts.warning + alerts.medium + alerts.low,
        d.patches_available, d.security_patches_available, d.disk_percent, d.eol_status
      ].map(escapeCsvCell).join(','));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
};
