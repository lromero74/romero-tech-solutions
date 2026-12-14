/** Admin referral list read model (split out of referralService.js; re-exported there, behavior unchanged). */

export async function listReferralsForAdmin(queryFn, { status, limit = 50, offset = 0 } = {}) {
  const lim = Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 50));
  const off = Math.max(0, Number.parseInt(offset, 10) || 0);
  const res = await queryFn(
    `SELECT r.id, r.status, r.review_flags, r.qualified_via, r.reject_reason, r.created_at, r.qualified_at,
            r.code_used, r.qualifying_invoice_id,
            TRIM(CONCAT(ru.first_name, ' ', ru.last_name)) AS referrer_name,
            TRIM(CONCAT(du.first_name, ' ', du.last_name)) AS referred_name,
            b.business_name AS referred_business_name,
            w.id AS reward_id, w.status AS reward_status, w.eligible_at, w.expires_at
       FROM referrals r
       JOIN users ru ON ru.id = r.referrer_user_id
       JOIN users du ON du.id = r.referred_user_id
       LEFT JOIN businesses b ON b.id = r.referred_business_id
       LEFT JOIN referral_rewards w ON w.referral_id = r.id
      WHERE ($1::text IS NULL OR r.status = $1)
      ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`,
    [status ?? null, lim, off]);
  return res.rows || [];
}
