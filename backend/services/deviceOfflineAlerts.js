/**
 * Device-offline alerts: raise an alert when a monitored device has been silent
 * (no heartbeat) for a long time, and auto-resolve it when the device is back.
 *
 * Same shape as backupCertAlerts.js: pure decision functions (unit tested) plus one
 * async sweep taking injected deps ({ query, fire, resolve?, getSettings? }) so this
 * module never imports the alert pipeline (alertEscalationService imports US).
 * `fire` is processHealthCheckResult (skipDedupe); `resolve` is
 * resolveClearedHealthCheckAlerts ({ agent_device_id, check_type, severity:'info' }).
 */

import { getSettings as getRuleSettings } from './alertRuleSettings.js';

export const OFFLINE_CHECK_TYPE = 'device_offline';
// Silent this long -> warning; this long -> critical. Laptops sleep with the lid closed, so they
// get much longer thresholds. NULL/unknown device_type uses the default.
export const OFFLINE_THRESHOLDS = Object.freeze({
  default: Object.freeze({ warning: 30, critical: 240 }),
  laptop: Object.freeze({ warning: 1440, critical: 4320 }),
});
export const OFFLINE_WARNING_MINUTES = OFFLINE_THRESHOLDS.default.warning;
export const OFFLINE_CRITICAL_MINUTES = OFFLINE_THRESHOLDS.default.critical;

export function thresholdsFor(deviceType) {
  return deviceType === 'laptop' ? OFFLINE_THRESHOLDS.laptop : OFFLINE_THRESHOLDS.default;
}
// One open alert per (agent, severity) while open, 60 min cooldown after resolution.
export const OFFLINE_COOLDOWN_MINUTES = 60;
// A device legitimately goes quiet (reboots) during a maintenance window: suppress while one
// is delivered/executing and for this long after it finishes.
export const MAINTENANCE_GRACE_MINUTES = 60;

/** 'warning' | 'critical' | null for a given number of silent minutes (per device type). */
export function offlineSeverity(minutesSilent, deviceType = null) {
  if (typeof minutesSilent !== 'number' || !Number.isFinite(minutesSilent)) return null;
  const t = thresholdsFor(deviceType);
  if (minutesSilent >= t.critical) return 'critical';
  if (minutesSilent >= t.warning) return 'warning';
  return null;
}

/** "45 minutes", "3 hours 5 minutes", "2 days 4 hours". */
export function formatSilence(minutes) {
  const m = Math.max(0, Math.floor(minutes));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (m < 60) return plural(m, 'minute');
  if (m < 1440) {
    const h = Math.floor(m / 60), r = m % 60;
    return r ? `${plural(h, 'hour')} ${plural(r, 'minute')}` : plural(h, 'hour');
  }
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return h ? `${plural(d, 'day')} ${plural(h, 'hour')}` : plural(d, 'day');
}

/**
 * Pure: alert descriptor for a device silent for `minutesSilent`, or null when not due.
 * device: { device_name, last_heartbeat, device_type }.
 */
export function evaluateOffline(device, minutesSilent) {
  const severity = offlineSeverity(minutesSilent, device && device.device_type);
  if (!severity) return null;
  const name = (device && device.device_name) || 'Unnamed device';
  const silent = formatSilence(minutesSilent);
  const last = device && device.last_heartbeat ? new Date(device.last_heartbeat).toISOString() : null;
  return {
    check_type: OFFLINE_CHECK_TYPE,
    severity,
    label: severity === 'critical' ? 'Device offline' : 'Device not responding',
    description: `${name} has not reported in for ${silent}${last ? ` (last heartbeat ${last})` : ''}.`,
    payload: { minutes_silent: Math.floor(minutesSilent), last_heartbeat: last },
  };
}

// --- async sweep (DB access injected) ---------------------------------------

const _settings = (deps) => (deps.getSettings ? deps.getSettings() : getRuleSettings(deps.query));

// Same monitored-device filter as agentMonitoringService, plus alerting opt-ins; trials excluded.
// NOTE: maintenance guard is a per-row boolean so we can still resolve/skip explicitly.
const CANDIDATES_SQL = `
  SELECT d.id, d.business_id, d.device_name, d.device_type, d.last_heartbeat,
         EXTRACT(EPOCH FROM (NOW() - d.last_heartbeat)) / 60 AS minutes_silent,
         EXISTS (
           SELECT 1 FROM agent_commands c
            WHERE c.agent_device_id = d.id
              AND c.command_type = 'run_maintenance_window'
              AND (c.status IN ('delivered', 'executing')
                   OR (c.status IN ('completed', 'completed_with_failures', 'failed')
                       AND c.completed_at > NOW() - make_interval(mins => $1::int)))
         ) AS in_maintenance
    FROM agent_devices d
   WHERE d.is_active = true AND d.soft_delete = false
     AND d.monitoring_enabled = true AND d.alerts_enabled = true
     AND d.is_trial IS NOT TRUE
     AND d.last_heartbeat IS NOT NULL`;

const OPEN_DEVICES_SQL = `
  SELECT DISTINCT agent_id FROM alert_history
   WHERE alert_type = 'health_check' AND (indicators_triggered ->> 'check_type') = $1
     AND resolved_at IS NULL AND agent_id IS NOT NULL`;

async function _alreadyRaised(query, agentId, severity) {
  const r = await query(
    `SELECT id FROM alert_history
      WHERE agent_id = $1 AND alert_type = 'health_check'
        AND (indicators_triggered ->> 'check_type') = $2
        AND severity = $3
        AND (resolved_at IS NULL
          OR resolved_at > NOW() - make_interval(mins => $4::int))
      LIMIT 1`,
    [agentId, OFFLINE_CHECK_TYPE, severity, OFFLINE_COOLDOWN_MINUTES]
  );
  return r.rows.length > 0;
}

/**
 * deps: { query, fire(input), resolve?({agent_device_id, check_type, severity}), getSettings? }.
 * Raises alerts for silent devices and resolves open alerts of devices that are reporting again
 * (or no longer qualify). Returns { fired: [...], resolved: [agentIds] }. Fail-open on the switch.
 */
export async function processDeviceOfflineSweep(deps) {
  const out = { fired: [], resolved: [] };
  if (!(await _settings(deps)).offlineEnabled) return out;

  const { rows } = await deps.query(CANDIDATES_SQL, [MAINTENANCE_GRACE_MINUTES]);
  const silentIds = new Set();
  for (const row of rows) {
    const minutes = Number(row.minutes_silent);
    if (offlineSeverity(minutes, row.device_type)) silentIds.add(row.id);
    if (row.in_maintenance) continue;
    const due = evaluateOffline(row, minutes);
    if (!due) continue;
    if (await _alreadyRaised(deps.query, row.id, due.severity)) continue;
    out.fired.push(await deps.fire({
      agent_device_id: row.id, business_id: row.business_id, device_name: row.device_name, ...due,
    }));
  }

  // Resolve open alerts for devices that are no longer silent (back online, deactivated, opted out).
  if (deps.resolve) {
    const open = await deps.query(OPEN_DEVICES_SQL, [OFFLINE_CHECK_TYPE]);
    const inMaintenance = new Set(rows.filter(r => r.in_maintenance).map(r => r.id));
    for (const { agent_id: id } of open.rows) {
      if (silentIds.has(id) || inMaintenance.has(id)) continue;
      await deps.resolve({ agent_device_id: id, check_type: OFFLINE_CHECK_TYPE, severity: 'info' });
      out.resolved.push(id);
    }
  }
  return out;
}
