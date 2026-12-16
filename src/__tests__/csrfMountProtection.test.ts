/**
 * Bug-sweep pass 2, High: cookie-authed mutations must be CSRF-guarded.
 * /api/push, /api/subscription and /api/service-types accept the HttpOnly
 * session cookie, so every mount must run a CSRF middleware (double-submit
 * tokens are skipped for Bearer-JWT callers inside the wrapper itself).
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'backend', 'server.js');

// Router variables mounted without CSRF: the Stripe webhook router is
// signature-verified, not cookie-authed, so it stays exempt by design.
// trustedDevicesRoutes exposes cookie-authed POST/DELETE/PUT (register,
// revoke, extend, rename), so both its mounts must be guarded too.
const PROTECTED_ROUTERS = ['pushRoutes', 'subscriptionRoutes', 'serviceTypesRoutes', 'trustedDevicesRoutes'];

describe('cookie-authed mounts run CSRF protection', () => {
  it('every protected mount line references a Csrf middleware', () => {
    const lines = fs.readFileSync(SERVER, 'utf8').split('\n');
    const offenders = PROTECTED_ROUTERS.filter((router) => {
      const mounts = lines.filter((l) => l.includes('app.use') && l.includes(router));
      return mounts.length === 0 || mounts.some((line) => !/Csrf/i.test(line));
    });
    expect(offenders).toEqual([]);
  });
});
