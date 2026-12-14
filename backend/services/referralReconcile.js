/**
 * Crash-window recovery for referral rewards. lifecycle.js claims a reward (status 'consumed') BEFORE inserting the
 * invoice and attaches consumed_invoice_id after. If the process dies in between (or the compensating release fails)
 * the reward would stay 'consumed' with no invoice forever. This reconciles such rows once they are older than
 * ORPHAN_CLAIM_MINUTES:
 *   - an invoice already exists for consumed_service_request_id  -> finalize consumed_invoice_id (stays consumed;
 *     never releases, so the reward cannot be spent twice)
 *   - no invoice exists                                           -> release to 'available' (atomic NOT EXISTS guard)
 *   - no consumed_service_request_id (cannot be matched)          -> left alone (counted as skipped)
 * Every change writes a referral_audit row. Never throws on a lost race.
 * Called from referralService.getAvailableReferralReward (per user) and the admin list (all users).
 */
import { writeAudit } from './referralService.js';

export const ORPHAN_CLAIM_MINUTES = 10;
const BATCH = 50;

export async function reconcileOrphanedClaims(queryFn, { userId = null, minutes = ORPHAN_CLAIM_MINUTES } = {}) {
  const out = { attached: 0, released: 0, skipped: 0 };
  const orphans = await queryFn(
    `SELECT id, referral_id, consumed_service_request_id FROM referral_rewards
      WHERE status = 'consumed' AND consumed_invoice_id IS NULL
        AND consumed_at < now() - ($1::int * interval '1 minute')
        AND ($2::uuid IS NULL OR referrer_user_id = $2)
      ORDER BY consumed_at ASC LIMIT ${BATCH}`,
    [minutes, userId]
  );
  for (const row of orphans.rows || []) {
    if (!row.consumed_service_request_id) { out.skipped += 1; continue; }
    const inv = await queryFn(
      'SELECT id FROM invoices WHERE service_request_id = $1 ORDER BY created_at ASC LIMIT 1',
      [row.consumed_service_request_id]
    );
    const invoiceId = inv.rows?.[0]?.id;
    if (invoiceId) {
      const upd = await queryFn(
        `UPDATE referral_rewards SET consumed_invoice_id = $2
          WHERE id = $1 AND status = 'consumed' AND consumed_invoice_id IS NULL RETURNING id, referral_id`,
        [row.id, invoiceId]
      );
      if (!upd.rows?.length) { out.skipped += 1; continue; }
      await writeAudit(queryFn, { rewardId: row.id, referralId: row.referral_id, event: 'reward_reconciled_attached',
        details: { invoiceId, serviceRequestId: row.consumed_service_request_id } });
      out.attached += 1;
      continue;
    }
    const rel = await queryFn(
      `UPDATE referral_rewards SET status = 'available', consumed_at = NULL, consumed_invoice_id = NULL,
              consumed_service_request_id = NULL
        WHERE id = $1 AND status = 'consumed' AND consumed_invoice_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM invoices WHERE service_request_id = $2)
        RETURNING id, referral_id`,
      [row.id, row.consumed_service_request_id]
    );
    if (!rel.rows?.length) { out.skipped += 1; continue; }
    await writeAudit(queryFn, { rewardId: row.id, referralId: row.referral_id, event: 'reward_reconciled_released',
      details: { serviceRequestId: row.consumed_service_request_id, olderThanMinutes: minutes } });
    out.released += 1;
  }
  return out;
}
