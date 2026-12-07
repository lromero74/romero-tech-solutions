/**
 * DB glue for the certificate_expiry ignore rules (see utils/certExpiryEvaluation.js).
 * `q` is a (text, params) => Promise<{rows}> function. Parameterised SQL only.
 */
import { evaluateCertificateExpiry, certIgnoreKey } from '../utils/certExpiryEvaluation.js';
import { certId } from './backupCertAlerts.js';

export async function loadIgnoreKeys(q, agentId) {
  const { rows } = await q('SELECT serial_number, subject FROM agent_cert_ignores WHERE agent_device_id = $1', [agentId]);
  return new Set(rows.map(r => certIgnoreKey(r.serial_number, r.subject)));
}

/**
 * Recompute severity for a certificate_expiry payload.
 * Returns { severity, passed, payload (copy with reported_severity + ignored_certs), effectivePayload (certs = non-ignored), ignored }.
 */
export function applyCertIgnores(payload, reportedSeverity, keys, now = new Date()) {
  const base = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const ev = evaluateCertificateExpiry(base.certs, keys, now);
  return {
    severity: ev.severity,
    passed: ev.severity === 'info',
    ignored: ev.ignored,
    payload: { ...base, reported_severity: base.reported_severity ?? reportedSeverity, ignored_certs: ev.ignored },
    effectivePayload: { ...base, certs: ev.effective },
    effective: ev.effective,
  };
}

/**
 * Re-evaluate a device's latest stored certificate_expiry result, update severity/passed/payload,
 * and set resolved_at on open per-certificate alerts that belong to now-ignored certs.
 * Returns { updated, severity, resolved } .
 */
export async function reevaluateDeviceCertResult(q, agentId, now = new Date()) {
  const { rows } = await q(
    `SELECT severity, payload FROM agent_check_results WHERE agent_device_id = $1 AND check_type = 'certificate_expiry'`, [agentId]);
  if (rows.length === 0) return { updated: false, severity: null, resolved: 0 };
  const keys = await loadIgnoreKeys(q, agentId);
  const stored = rows[0].payload || {};
  // Recompute from the full cert list the agent sent; keep the agent's original severity.
  const r = applyCertIgnores(stored, stored.reported_severity ?? rows[0].severity, keys, now);
  await q(
    `UPDATE agent_check_results SET severity = $2, passed = $3, payload = $4
      WHERE agent_device_id = $1 AND check_type = 'certificate_expiry'`,
    [agentId, r.severity, r.passed, JSON.stringify(r.payload)]);

  // Per-certificate alerts have check_type 'certificate_expiry:<band>:<serial>@<not_after>'.
  const ignoredIds = new Set(r.ignored.map(c => certId(c)));
  const effectiveIds = new Set(r.effective.map(c => certId(c)));
  const open = await q(
    `SELECT id, indicators_triggered ->> 'check_type' AS check_type FROM alert_history
      WHERE agent_id = $1 AND alert_type = 'health_check' AND resolved_at IS NULL
        AND (indicators_triggered ->> 'check_type') LIKE 'certificate\\_expiry:%'`, [agentId]);
  const ids = open.rows.filter(a => {
    const m = /^certificate_expiry:[^:]+:(.*)$/s.exec(a.check_type || '');
    return m && ignoredIds.has(m[1]) && !effectiveIds.has(m[1]);
  }).map(a => a.id);
  if (ids.length) await q('UPDATE alert_history SET resolved_at = now() WHERE id = ANY($1::int[]) AND resolved_at IS NULL', [ids]);
  // Aggregate alerts (check_type exactly 'certificate_expiry', title 'Certificate Expiry — <sev>') are
  // only resolved once nothing non-ignored is left (severity info).
  let plain = 0;
  if (r.severity === 'info') {
    const res = await q(
      `UPDATE alert_history SET resolved_at = now()
        WHERE agent_id = $1 AND alert_type = 'health_check' AND resolved_at IS NULL
          AND (indicators_triggered ->> 'check_type') = 'certificate_expiry'
        RETURNING id`, [agentId]);
    plain = (res.rows || []).length;
  }
  return { updated: true, severity: r.severity, resolved: ids.length + plain };
}
