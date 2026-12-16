/**
 * Single home for the session cookie's name and flags (pass-2 sweep, Low).
 *
 * __Host- prefix in production locks the cookie to this exact host over
 * HTTPS (requires Secure, Path=/, and no Domain), defeating cookie-tossing
 * from sibling subdomains or preview deployments. Plain localhost dev cannot
 * set __Host- cookies (not a secure context), so development keeps the bare
 * name. Every set/read/clear site must use these helpers — never the literal.
 */
export function sessionCookieName(env = process.env.NODE_ENV) {
  return env === 'production' ? '__Host-sessionToken' : 'sessionToken';
}

export function sessionCookieOptions(maxAge, env = process.env.NODE_ENV) {
  return {
    httpOnly: true,
    secure: env === 'production',
    sameSite: env === 'production' ? 'strict' : 'lax',
    ...(maxAge === undefined ? {} : { maxAge }),
    path: '/',
  };
}
