// Pass-2 sweep, Low: __Host- prefix defeats cookie-tossing from sibling
// subdomains; dev keeps the bare name (localhost cannot set __Host-).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionCookieName, sessionCookieOptions } from './sessionCookie.js';

test('production uses the __Host- prefix with strict secure flags', () => {
  assert.equal(sessionCookieName('production'), '__Host-sessionToken');
  const opts = sessionCookieOptions(3600000, 'production');
  assert.equal(opts.secure, true);
  assert.equal(opts.sameSite, 'strict');
  assert.equal(opts.path, '/');
  assert.equal(opts.httpOnly, true);
  assert.equal(opts.maxAge, 3600000);
});

test('non-production keeps the settable bare name', () => {
  assert.equal(sessionCookieName('development'), 'sessionToken');
  assert.equal(sessionCookieName('test'), 'sessionToken');
  const opts = sessionCookieOptions(undefined, 'development');
  assert.equal(opts.secure, false);
  assert.equal(opts.sameSite, 'lax');
  assert.ok(!('maxAge' in opts));
});
