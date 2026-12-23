/**
 * CSRF wrapper middlewares (extracted from server.js so they are importable
 * and behaviorally testable; the real doubleCsrf instance stays configured
 * in server.js and is injected here).
 *
 * - conditionalCsrfProtection: skips pre-authentication endpoints.
 * - methodBasedCsrfProtection: skips safe methods (GET/HEAD/OPTIONS are
 *   already ignored by csrf-csrf itself; the explicit GET skip keeps logs
 *   and intent clear).
 * - cookieCsrfProtection: Bearer callers (a session token in the header, no
 *   CSRF cookie) are exempt — an Authorization header is not ambient, a
 *   cross-site form cannot set one without a preflight — while cookie-authed
 *   browser calls go through the double-submit check.
 */

const PRE_AUTH_ENDPOINTS = [
  '/admin-login-mfa',
  '/bootstrap-admin',
  '/verify-admin-mfa',
  '/verify-client-mfa',
  '/login',
  '/signin',
  '/client-login',
  '/check-admin',
  '/trusted-device-login',
  '/send-verification',
  '/register-client',
  '/client-password-requirements',
  '/trial-magic-login',
  '/agent-magic-login',
  '/forgot-password', // bare fetch in authService (no CSRF token); pre-auth by design
  '/reset-password', // bare fetch in authService (no CSRF token); pre-auth by design
  '/verify-setup-invite', // bare fetch in authService (no CSRF token); pre-auth by design
  '/claim-setup-invite', // bare fetch in authService (no CSRF token); pre-auth by design
  '/heartbeat', // Session heartbeat - already secured by session token validation
  '/validate-session', // Session validation - already secured by session token validation
  '/extend-session', // Session extension - already secured by session token validation
];

export const createConditionalCsrfProtection = (doubleCsrfProtection) => (req, res, next) => {
  // NOTE: When middleware is mounted at /api/auth, req.path does NOT include the /api/auth prefix
  if (PRE_AUTH_ENDPOINTS.some((endpoint) => req.path === endpoint || req.path.startsWith(endpoint))) {
    console.log(`🔓 Skipping CSRF protection for pre-auth endpoint: ${req.path}`);
    return next();
  }

  console.log(`🔒 Applying CSRF protection for endpoint: ${req.path}`);
  return doubleCsrfProtection(req, res, next);
};

export const createMethodBasedCsrfProtection = (doubleCsrfProtection) => (req, res, next) => {
  if (req.method === 'GET') {
    console.log(`🔓 Skipping CSRF protection for GET request: ${req.path}`);
    return next();
  }

  console.log(`🔒 Applying CSRF protection for ${req.method} request: ${req.path}`);
  return doubleCsrfProtection(req, res, next);
};

export const createCookieCsrfProtection = (methodBasedCsrfProtection) => (req, res, next) => {
  // Exempt only a real Bearer credential. A junk/garbage header value must
  // never skip the check: combined with a valid cookie it would otherwise
  // pass with neither proof of token possession nor a CSRF token.
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.length > 7 && auth.toLowerCase().startsWith('bearer ')) {
    return next();
  }
  return methodBasedCsrfProtection(req, res, next);
};
