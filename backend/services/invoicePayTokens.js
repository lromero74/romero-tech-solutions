// Single authoritative implementation of one-invoice pay links (migration 085).
// The raw token is shown once to the caller; only its sha256 hex is stored or logged.
import { randomBytes, createHash } from 'node:crypto';

const PUBLIC_SITE_URL = 'https://romerotechsolutions.com';
// invoices.check_payment_status allows: due, pending, paid, failed, overdue, comped.
// 'comped' (complimentary) and 'paid' are never payable; a 'failed' attempt may be retried.
export const PAYABLE_STATUSES = Object.freeze(['due', 'pending', 'overdue', 'failed']);
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

export const hashToken = (token) => createHash('sha256').update(token).digest('hex');
export const tokenFingerprint = (token) => hashToken(String(token ?? '')).slice(0, 6);
export const buildPayUrl = (token) => `${PUBLIC_SITE_URL}/pay/${token}`;

/** Hide the token segment in access-log URLs: /api/public/pay/<token>[/...] */
export const redactPayTokenInUrl = (url) =>
  typeof url === 'string' ? url.replace(/(\/api\/public\/pay\/)[^/?#]+/, '$1[redacted]') : url;

/**
 * Mint a link (revokes earlier active links of the invoice in the SAME statement).
 * @returns {{token: string, expiresAt: Date}}
 */
export async function mintPayToken(query, invoiceId, { createdByEmployeeId = null, ttlDays = 30 } = {}) {
  const token = randomBytes(32).toString('base64url');
  const result = await query(
    `WITH revoked AS (
       UPDATE invoice_pay_tokens SET revoked_at = now()
       WHERE invoice_id = $1 AND revoked_at IS NULL
       RETURNING id
     )
     INSERT INTO invoice_pay_tokens (invoice_id, token_hash, expires_at, created_by_employee_id)
     VALUES ($1, $2, now() + make_interval(days => $3::int), $4)
     RETURNING expires_at`,
    [invoiceId, hashToken(token), ttlDays, createdByEmployeeId]
  );
  return { token, expiresAt: result.rows[0].expires_at };
}

export async function revokePayTokens(query, invoiceId) {
  await query(
    'UPDATE invoice_pay_tokens SET revoked_at = now() WHERE invoice_id = $1 AND revoked_at IS NULL',
    [invoiceId]
  );
}

/**
 * Resolve a raw token. Unknown / malformed / revoked / expired all return the same null.
 * Otherwise { invoice (raw row, internal), payable, alreadyPaid }.
 */
export async function resolvePayToken(query, rawToken, { now = () => new Date() } = {}) {
  if (typeof rawToken !== 'string' || !TOKEN_RE.test(rawToken)) return null;
  const { rows } = await query(
    `SELECT t.id AS token_id, t.expires_at, t.revoked_at,
            i.id, i.invoice_number, i.issue_date, i.due_date, i.business_id, i.payment_status,
            i.subtotal, i.tax_rate, i.tax_amount, i.total_amount, i.work_description,
            i.standard_hours, i.standard_rate, i.standard_cost,
            i.premium_hours, i.premium_rate, i.premium_cost,
            i.emergency_hours, i.emergency_rate, i.emergency_cost,
            i.waived_hours, i.is_first_service_request,
            i.original_cost_estimate, i.actual_hours_breakdown,
            i.service_request_id, i.payment_date,
            b.business_name, b.is_individual,
            cu.first_name AS client_first_name, cu.last_name AS client_last_name
       FROM invoice_pay_tokens t
       JOIN invoices i ON i.id = t.invoice_id
       JOIN businesses b ON b.id = i.business_id
       LEFT JOIN service_requests sr ON sr.id = i.service_request_id
       LEFT JOIN users cu ON cu.id = sr.client_id
      WHERE t.token_hash = $1`,
    [hashToken(rawToken)]
  );
  const row = rows[0];
  if (!row || row.revoked_at || new Date(row.expires_at) <= now()) return null;
  try { await query('UPDATE invoice_pay_tokens SET last_used_at = now() WHERE id = $1', [row.token_id]); } catch { /* best effort */ }
  const alreadyPaid = row.payment_status === 'paid';
  const payable = PAYABLE_STATUSES.includes(row.payment_status) && Number(row.total_amount) > 0;
  return { invoice: row, payable, alreadyPaid };
}
