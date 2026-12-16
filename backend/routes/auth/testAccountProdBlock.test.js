// Adversarial review, minor 9: the pass-2 test-account handling was
// message-only in production — a live MFA code row was still generated and
// stored, and requiresMfa:true + a resend token were returned. In production
// a test account must be refused outright (403) before anything is minted.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-test-account-block';

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const PASSWORD = 'Str0ng!Passw0rd#1';
const HASH = bcrypt.hashSync(PASSWORD, 4);
const calls = [];

const TEST_USER = {
  id: 'u-test', email: 't@example.com', first_name: 'T', last_name: 'T',
  password_hash: HASH, role: 'client', email_verified: true,
  mfa_enabled: true, mfa_email: 't@example.com', is_test_account: true,
  business_name: 'B', business_id: 'b1', user_type: 'client',
};

mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
  const s = String(sql);
  calls.push({ s, params });
  if (/FROM users u\s+LEFT JOIN businesses/.test(s)) return { rows: [TEST_USER] };
  if (/FROM users u\s+WHERE u\.id = \$1 AND u\.mfa_enabled = true/.test(s)) {
    return { rows: params[0] === 'u-test' ? [TEST_USER] : [] };
  }
  if (/SELECT language_preference FROM users/.test(s)) return { rows: [{ language_preference: 'en' }] };
  if (/information_schema\.tables/.test(s)) return { rows: [{ table_exists: false }] };
  return { rows: [], rowCount: 1 };
});

const { emailService } = await import('../../services/emailService.js');
const sent = [];
mock.method(emailService, 'sendClientMfaEmail', async (...a) => { sent.push(a); return true; });

const { mintMfaResendToken } = await import('../../utils/mfaResendToken.js');
const { default: sessionRouter } = await import('./session.js');
const { default: mfaRouter } = await import('./mfa.js');

const handlerFor = (router, method, path) => {
  const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  const st = layer.route.stack;
  return st[st.length - 1].handle;
};

const mkReq = (body) => ({
  body, ip: '127.0.0.1', cookies: {}, headers: {},
  get: (h) => (String(h).toLowerCase() === 'user-agent' ? 'test-agent' : undefined),
});
const mkRes = () => ({
  statusCode: 200, body: null,
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; },
  cookie() { return this; },
});

const mfaCodeWrites = () =>
  calls.filter((c) => /^[\s(]*INSERT/i.test(c.s) && /mfa/i.test(c.s));

function withProductionEnv(fn) {
  return async (...args) => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    calls.length = 0;
    sent.length = 0;
    try {
      return await fn(...args);
    } finally {
      process.env.NODE_ENV = prev;
    }
  };
}

test('production: test-account client login is 403 with no code minted', withProductionEnv(async () => {
  const handle = handlerFor(sessionRouter, 'post', '/login');
  const req = mkReq({ email: TEST_USER.email, password: PASSWORD });
  const res = mkRes();
  await handle(req, res, () => {});
  assert.equal(res.statusCode, 403);
  assert.match(String(res.body?.message || ''), /test account/i);
  assert.equal(mfaCodeWrites().length, 0, 'no MFA code row may be stored for a blocked test account');
  assert.equal(sent.length, 0, 'nothing may be emailed for a blocked test account');
}));

test('production: test-account MFA resend is 403 with no code minted', withProductionEnv(async () => {
  const handle = handlerFor(mfaRouter, 'post', '/resend-client-mfa');
  const token = mintMfaResendToken(TEST_USER.id, TEST_USER.email, 'client');
  const req = mkReq({ mfaResendToken: token });
  const res = mkRes();
  await handle(req, res, () => {});
  assert.equal(res.statusCode, 403);
  assert.equal(mfaCodeWrites().length, 0, 'no MFA code row may be stored for a blocked test account');
  assert.equal(sent.length, 0, 'nothing may be emailed for a blocked test account');
}));
