/**
 * Server-side severity for the agent's certificate_expiry check.
 * The agent reports critical if ANY cert is expired (even long-dead Apple intermediates);
 * we recompute with the same thresholds after removing ignored certs. Pure, never throws.
 *
 * A cert is ignored (listed, but never counted toward severity or alerts) when:
 *   - builtin_apple_system: issuer contains "O=Apple Inc." AND source === "System.keychain"
 *   - device_list: (serial_number, subject) is in the per-device ignore set
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const APPLE_ISSUER_MARKER = 'O=Apple Inc.';
export const APPLE_SYSTEM_SOURCE = 'System.keychain';

const s = (v) => (typeof v === 'string' ? v : '');

/** Stable key for the ignore set. NUL separator cannot appear in the text values. */
export function certIgnoreKey(serial, subject) {
  return `${s(serial)}\u0000${s(subject)}`;
}

export function isBuiltinAppleSystemCert(cert) {
  return s(cert && cert.issuer).includes(APPLE_ISSUER_MARKER) && (cert && cert.source) === APPLE_SYSTEM_SOURCE;
}

function daysUntil(cert, nowMs) {
  const t = Date.parse(s(cert.not_after));
  if (!Number.isNaN(t)) return (t - nowMs) / DAY_MS;
  return typeof cert.days_until_expiry === 'number' && Number.isFinite(cert.days_until_expiry) ? cert.days_until_expiry : null;
}

export function severityForDays(days) {
  if (days === null || days === undefined) return 'info';
  if (days < 7) return 'critical';
  if (days < 30) return 'warning';
  return 'info';
}

/**
 * @param {unknown} certs payload.certs
 * @param {Set<string>|Iterable<string>} ignoredKeys keys from certIgnoreKey
 * @param {Date|number} now
 */
export function evaluateCertificateExpiry(certs, ignoredKeys, now = new Date()) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const keys = ignoredKeys instanceof Set ? ignoredKeys : new Set(ignoredKeys || []);
  const effective = [];
  const ignored = [];
  let soonest = null;
  let soonestDays = null;
  for (const cert of Array.isArray(certs) ? certs : []) {
    if (!cert || typeof cert !== 'object') continue;
    let reason = null;
    if (isBuiltinAppleSystemCert(cert)) reason = 'builtin_apple_system';
    else if (keys.has(certIgnoreKey(cert.serial_number, cert.subject))) reason = 'device_list';
    if (reason) { ignored.push({ ...cert, ignored_reason: reason }); continue; }
    effective.push(cert);
    const d = daysUntil(cert, nowMs);
    if (d !== null && (soonestDays === null || d < soonestDays)) { soonestDays = d; soonest = cert; }
  }
  return { severity: severityForDays(soonestDays), effective, ignored, soonest };
}
