import jwt from 'jsonwebtoken';

/**
 * Short-lived proof that the caller just passed the PASSWORD step of a login.
 *
 * The client /client-login (and /login) endpoints mint one in the same
 * response that says "MFA required" (and has already emailed the first code).
 * POST /resend-client-mfa then requires it, so an anonymous caller who merely
 * knows an email/user id can no longer trigger codes to that user.
 *
 * Stateless signed JWT (same JWT_SECRET pattern as mintSetupInviteToken):
 * purpose-bound (type), user-type-bound, 10 minutes. It is NOT single-use;
 * abuse of a leaked token is bounded by its TTL and mfaVerifyLimiter.
 * It is never a session: it authorises nothing but "resend my login code".
 */
export const MFA_RESEND_TOKEN_TTL_SECONDS = 10 * 60;
const TOKEN_TYPE = 'mfa_resend';

export function mintMfaResendToken(userId, email, userType = 'client') {
  return jwt.sign(
    { type: TOKEN_TYPE, userId: String(userId), email, userType },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: MFA_RESEND_TOKEN_TTL_SECONDS }
  );
}

/**
 * Returns { userId, email, userType } for a valid token of the expected user
 * type, otherwise null (missing, malformed, expired, wrong purpose, wrong user
 * type, or wrong signature).
 */
export function verifyMfaResendToken(token, expectedUserType) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return null;
  try {
    const p = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (p.type !== TOKEN_TYPE || p.userType !== expectedUserType) return null;
    if (typeof p.userId !== 'string' || typeof p.email !== 'string') return null;
    return { userId: p.userId, email: p.email, userType: p.userType };
  } catch {
    return null;
  }
}
