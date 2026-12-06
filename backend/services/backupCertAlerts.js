/**
 * Backup-issue and certificate-expiry alert logic (Lane A1).
 *
 * Pure decision functions (unit tested) plus two thin async evaluators that
 * take an injected `deps` ({ query, fire }) so this module never imports the
 * alert pipeline (alertEscalationService imports US, not the reverse).
 * `fire` is processHealthCheckResult, so delivery, subscribers and the
 * alert_history row shape are the existing pipeline; titles name their metric.
 */

import { getSettings as getRuleSettings } from './alertRuleSettings.js';

export const BACKUP_CHECK_TYPE = 'backup_issues';
export const CERT_CHECK_TYPE = 'certificate_expiry';

// Backup alert dedupe: one open alert per (agent, severity) for 24h, and a
// 60 minute cooldown after resolution (same rule as alertHistoryService).
export const BACKUP_OPEN_HOURS = 24;
export const BACKUP_COOLDOWN_MINUTES = 60;

// Certs expired longer ago than this are treated as stale trust-store noise
// (system CA stores contain many long-dead roots) and never alerted.
export const CERT_EXPIRED_MAX_AGE_DAYS = 30;
// Safety cap on cert alerts raised from a single report.
export const CERT_MAX_ALERTS_PER_REPORT = 10;

// System CA trust bundles hold long-expired roots that are not actionable.
// Distinguishable only by the agent-reported `source` PATH (file bundles and the
// macOS System keychain). The agent's generic 'security' source label for other
// keychains (login keychain: user-installed/leaf certs) is NOT excluded, because the
// payload does not say whether a macOS cert came from a root store.
const SYSTEM_TRUST_SOURCE_RE = /ca-bundle|ca-certificates|cert\.pem|System\.keychain/i;
export function isSystemTrustSource(source) {
  return typeof source === 'string' && SYSTEM_TRUST_SOURCE_RE.test(source);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * backups_with_issues > 0 -> warning alert. Returns null when healthy.
 * Names the failing backups when backup_data identifies them.
 */
export function evaluateBackupMetric(metric) {
  const issues = Number(metric && metric.backups_with_issues) || 0;
  if (issues <= 0) return null;
  let names = [];
  const data = metric.backup_data;
  if (Array.isArray(data)) {
    names = data
      .filter(b => b && (b.error_message || b.status === 'error' || b.status === 'failed'))
      .map(b => b.name)
      .filter(Boolean);
  }
  const detail = names.length ? ` (${names.join(', ')})` : '';
  return {
    check_type: BACKUP_CHECK_TYPE,
    severity: 'warning',
    label: 'Backup issues detected',
    description: `${issues} backup job${issues === 1 ? '' : 's'} reported issues${detail}.`,
    payload: { backups_with_issues: issues, backups_detected: Number(metric.backups_detected) || 0, names },
  };
}

/**
 * Band for days remaining. Tightest crossed band wins:
 * expired (<=0) critical, <=7 critical, <=14 warning, <=30 warning.
 * Expired more than CERT_EXPIRED_MAX_AGE_DAYS ago -> null (stale).
 */
export function certBand(daysRemaining) {
  if (typeof daysRemaining !== 'number' || Number.isNaN(daysRemaining)) return null;
  if (daysRemaining <= 0) {
    return daysRemaining >= -CERT_EXPIRED_MAX_AGE_DAYS ? { band: 'expired', severity: 'critical' } : null;
  }
  if (daysRemaining <= 7) return { band: '7d', severity: 'critical' };
  if (daysRemaining <= 14) return { band: '14d', severity: 'warning' };
  if (daysRemaining <= 30) return { band: '30d', severity: 'warning' };
  return null;
}

/** Stable per-certificate id; includes not_after so a renewed cert is new. */
export function certId(cert) {
  return `${cert.serial_number || cert.subject || 'unknown'}@${cert.not_after}`;
}

/**
 * From a certificate_expiry payload ({certs:[{subject,not_after,serial_number}]})
 * compute the alerts that are due. Days are recomputed from not_after vs `now`
 * (the agent's days_until_expiry may be stale). Pure.
 */
export function evaluateCertPayload(payload, now = new Date()) {
  const certs = payload && Array.isArray(payload.certs) ? payload.certs : [];
  const out = [];
  for (const cert of certs) {
    if (!cert || !cert.not_after) continue;
    if (isSystemTrustSource(cert.source)) continue;
    const t = Date.parse(cert.not_after);
    if (Number.isNaN(t)) continue;
    const days = Math.floor((t - now.getTime()) / DAY_MS);
    const b = certBand(days);
    if (!b) continue;
    const subject = cert.subject || 'unknown subject';
    const when = b.band === 'expired'
      ? `expired ${Math.abs(days)} day(s) ago`
      : `expires in ${days} day(s)`;
    out.push({
      check_type: `${CERT_CHECK_TYPE}:${b.band}:${certId(cert)}`,
      severity: b.severity,
      label: b.band === 'expired' ? 'Certificate expired' : `Certificate expiring (${b.band})`,
      description: `Certificate "${subject}" ${when} (not_after ${cert.not_after}).`,
      payload: { subject, issuer: cert.issuer || null, not_after: cert.not_after, days_remaining: days, band: b.band, source: cert.source || null },
    });
  }
  // Most urgent first, then cap.
  out.sort((a, b) => a.payload.days_remaining - b.payload.days_remaining);
  return out.slice(0, CERT_MAX_ALERTS_PER_REPORT);
}

// --- async evaluators (DB access injected) ---------------------------------

async function _backupAlreadyRaised(query, agentId, severity) {
  const r = await query(
    `SELECT id FROM alert_history
      WHERE agent_id = $1 AND alert_type = 'health_check'
        AND (indicators_triggered ->> 'check_type') = $2
        AND severity = $3
        AND ((resolved_at IS NULL AND triggered_at > NOW() - make_interval(hours => $4::int))
          OR (resolved_at IS NOT NULL AND resolved_at > NOW() - make_interval(mins => $5::int)))
      LIMIT 1`,
    [agentId, BACKUP_CHECK_TYPE, severity, BACKUP_OPEN_HOURS, BACKUP_COOLDOWN_MINUTES]
  );
  return r.rows.length > 0;
}

async function _certBandAlreadyRaised(query, agentId, checkType) {
  // No time window: one alert per certificate per band, ever (resolved or not).
  const r = await query(
    `SELECT id FROM alert_history
      WHERE agent_id = $1 AND alert_type = 'health_check'
        AND (indicators_triggered ->> 'check_type') = $2
      LIMIT 1`,
    [agentId, checkType]
  );
  return r.rows.length > 0;
}

// Staff switches (alertRuleSettings). deps.getSettings overrides the cached DB read (tests).
const _settings = (deps) => (deps.getSettings ? deps.getSettings() : getRuleSettings(deps.query));

/** deps: { query, fire(input), getSettings? }. Returns array of fired alert results. */
export async function processBackupMetric({ agent_device_id, business_id, device_name, metric }, deps) {
  const due = evaluateBackupMetric(metric);
  if (!due) return [];
  if (!(await _settings(deps)).backupEnabled) return [];
  if (await _backupAlreadyRaised(deps.query, agent_device_id, due.severity)) return [];
  const res = await deps.fire({ agent_device_id, business_id, device_name, ...due });
  return [res];
}

/** deps: { query, fire(input), getSettings? }. */
export async function processCertificatePayload({ agent_device_id, business_id, device_name, payload, now }, deps) {
  const results = [];
  if (!(await _settings(deps)).certificateEnabled) return results;
  for (const due of evaluateCertPayload(payload, now)) {
    if (await _certBandAlreadyRaised(deps.query, agent_device_id, due.check_type)) continue;
    results.push(await deps.fire({ agent_device_id, business_id, device_name, ...due }));
  }
  return results;
}
