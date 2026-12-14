/**
 * Qualification-time fraud flags (split out of referralService.js; behavior unchanged).
 * Pure functions of an injected queryFn + deps; any non-empty result sends the referral to needs_review.
 */
import { logger } from '../utils/logger.js';

export async function referrerFlags(queryFn, referral) {
  const r = await queryFn(
    `SELECT 1 FROM users u LEFT JOIN businesses b ON b.id = u.business_id
      WHERE u.id = $1 AND COALESCE(u.is_active, true) AND NOT COALESCE(u.soft_delete, false)
        AND (b.id IS NULL OR (COALESCE(b.is_active, true) AND NOT COALESCE(b.soft_delete, false))) LIMIT 1`,
    [referral.referrer_user_id]
  );
  return r.rows?.length ? [] : ['referrer_inactive'];
}

export async function cardFlags(queryFn, referral, invoice, deps) {
  // A manually recorded payment (cash/check/etc.) has no card to fingerprint; the other fraud flags still apply.
  if (deps.manual) return [];
  const rows = await queryFn(
    `SELECT DISTINCT i.stripe_payment_method_id AS pm FROM invoices i
       JOIN users u ON u.business_id = i.business_id
      WHERE u.id = $1 AND i.payment_status = 'paid' AND i.stripe_payment_method_id IS NOT NULL LIMIT 20`,
    [referral.referrer_user_id]
  );
  const referrerPms = (rows.rows || []).map((r) => r.pm);
  if (referrerPms.length === 0) return [];
  if (typeof deps.getPaymentMethod !== 'function' || !invoice.stripe_payment_method_id) return ['card_check_failed'];
  try {
    const referredFp = (await deps.getPaymentMethod(invoice.stripe_payment_method_id))?.card?.fingerprint;
    for (const pm of referrerPms) {
      const fp = (await deps.getPaymentMethod(pm))?.card?.fingerprint;
      if (fp && referredFp && fp === referredFp) return ['card_fingerprint_match'];
    }
    return referredFp ? [] : ['card_check_failed'];
  } catch (err) {
    logger.warn(`[referralService] card fingerprint check failed: ${err.message}`);
    return ['card_check_failed'];
  }
}
