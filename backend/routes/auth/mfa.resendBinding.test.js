// Security regression: POST /resend-client-mfa and POST /send-mfa-code were
// unauthenticated and trusted an email / userId from the request body, so
// anyone could trigger MFA emails/SMS to a victim and overwrite their pending
// code. resend now requires the mfaResendToken minted by the client login
// step (after the password check); send-mfa-code requires a signed-in client.
// Real handlers run on a stubbed pg Pool and stubbed senders.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-mfa-resend-binding';

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const PASSWORD = 'Str0ng!Passw0rd#1';
const HASH = bcrypt.hashSync(PASSWORD, 4);
const calls = [];
mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
  const s = String(sql);
  calls.push({ s, params });
  if (/FROM users u\s+LEFT JOIN businesses/.test(s)) {
    return { rows: [{ id: 'u-victim', email: 'v@example.com', first_name: 'Vic', last_name: 'T', password_hash: HASH,
      role: 'client', email_verified: true, mfa_enabled: true, mfa_email: 'v@example.com', is_test_account: false,
      business_name: 'B', business_id: 'b1', user_type: 'client' }] };
  }
  if (/FROM users u\s+WHERE u\.id = \$1 AND u\.mfa_enabled = true/.test(s)) {
    return { rows: params[0] === 'u-victim'
      ? [{ id: 'u-victim', email: 'v@example.com', first_name: 'Vic', last_name: 'T', mfa_enabled: true, mfa_email: 'v@example.com', is_test_account: false }]
      : [] };
  }
  if (/information_schema\.tables/.test(s)) return { rows: [{ table_exists: false }] };
  if (/SELECT language_preference FROM users/.test(s)) return { rows: [{ language_preference: 'en' }] };
  if (/SELECT email, phone_number, phone_verified/.test(s)) {
    return { rows: [{ email: 'me@example.com', phone_number: null, phone_verified: false, first_name: 'Me', language_preference: 'en', mfa_method: 'email' }] };
  }
  return { rows: [], rowCount: 1 };
});

const { emailService } = await import('../../services/emailService.js');
const sent = [];
mock.method(emailService, 'sendClientMfaEmail', async (...a) => { sent.push(a); return true; });
const { authMiddleware } = await import('../../middleware/authMiddleware.js');
const { mintMfaResendToken, verifyMfaResendToken } = await import('../../utils/mfaResendToken.js');
const { default: mfaRouter } = await import('./mfa.js');
const { default: magicLinkRouter } = await import('./magicLink.js');
const { default: sessionRouter } = await import('./session.js');

const layerFor = (router, method, path) =>
  router.stack.find(l => l.route && l.route.path === path && l.route.methods[method]);
const handlerFor = (router, method, path) => {
  const st = layerFor(router, method, path).route.stack;
  return st[st.length - 1].handle;
};
const mkRes = () => ({
  statusCode: 200, body: null,
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; },
  cookie() { return this; }
});
const mkReq = (body, extra = {}) => ({ body, ip: '9.9.9.9', get: () => 'ua', connection: {}, socket: {}, ...extra });
const resend = handlerFor(mfaRouter, 'post', '/resend-client-mfa');
const sendCode = handlerFor(mfaRouter, 'post', '/send-mfa-code');
const writes = () => calls.filter(c => /^\s*(UPDATE|INSERT)/i.test(c.s));
const reset = () => { calls.length = 0; sent.length = 0; };

test('token helper: valid round trip; rejects wrong type, user type, secret, expiry, junk', () => {
  const t = mintMfaResendToken('u-victim', 'v@example.com', 'client');
  assert.deepEqual(verifyMfaResendToken(t, 'client'), { userId: 'u-victim', email: 'v@example.com', userType: 'client' });
  assert.equal(verifyMfaResendToken(t, 'employee'), null, 'not reusable across user types');
  const emp = mintMfaResendToken('e1', 'e@example.com', 'employee');
  assert.equal(verifyMfaResendToken(emp, 'client'), null);
  const other = jwt.sign({ type: 'client_setup_invite', userId: 'u-victim', email: 'v@example.com', userType: 'client' }, process.env.JWT_SECRET);
  assert.equal(verifyMfaResendToken(other, 'client'), null, 'other JWT purposes are not accepted');
  const badSig = jwt.sign({ type: 'mfa_resend', userId: 'u-victim', email: 'v@example.com', userType: 'client' }, 'wrong-secret');
  assert.equal(verifyMfaResendToken(badSig, 'client'), null);
  const expired = jwt.sign({ type: 'mfa_resend', userId: 'u-victim', email: 'v@example.com', userType: 'client' }, process.env.JWT_SECRET, { expiresIn: -10 });
  assert.equal(verifyMfaResendToken(expired, 'client'), null);
  const none = jwt.sign({ type: 'mfa_resend', userId: 'u-victim', email: 'v@example.com', userType: 'client' }, '', { algorithm: 'none' });
  assert.equal(verifyMfaResendToken(none, 'client'), null);
  for (const junk of [undefined, null, '', 'abc', 123, {}, ['x'], 'a'.repeat(5000)]) {
    assert.equal(verifyMfaResendToken(junk, 'client'), null);
  }
  assert.ok(jwt.decode(t).exp - jwt.decode(t).iat <= 600, 'TTL is at most 10 minutes');
});

test('resend-client-mfa: missing / invalid / expired / wrong-type token -> 401, no DB access, nothing sent', async () => {
  const expired = jwt.sign({ type: 'mfa_resend', userId: 'u-victim', email: 'v@example.com', userType: 'client' }, process.env.JWT_SECRET, { expiresIn: -10 });
  const employeeTok = mintMfaResendToken('u-victim', 'v@example.com', 'employee');
  for (const body of [
    { email: 'v@example.com' },                                  // the old attack: email only
    { email: 'v@example.com', mfaResendToken: 'garbage' },
    { email: 'v@example.com', mfaResendToken: expired },
    { email: 'v@example.com', mfaResendToken: employeeTok },
    { mfaResendToken: { $ne: 1 } }
  ]) {
    reset();
    const res = mkRes();
    await resend(mkReq(body), res);
    assert.equal(res.statusCode, 401, JSON.stringify(body));
    assert.equal(calls.length, 0);
    assert.equal(sent.length, 0);
  }
});

test('resend-client-mfa: valid token sends the code to the token user and stores it', async () => {
  reset();
  const res = mkRes();
  await resend(mkReq({ email: 'v@example.com', mfaResendToken: mintMfaResendToken('u-victim', 'v@example.com', 'client') }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'v@example.com');
  const w = writes();
  assert.equal(w.length, 1);
  assert.equal(w[0].params[0], 'u-victim');
});

test('resend-client-mfa: email omitted is fine (identity comes from the token)', async () => {
  reset();
  const res = mkRes();
  await resend(mkReq({ mfaResendToken: mintMfaResendToken('u-victim', 'v@example.com', 'client') }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(sent.length, 1);
});

test('resend-client-mfa: body email that conflicts with the token is rejected (403), nothing written/sent', async () => {
  for (const email of ['other@example.com', { $ne: null }, ['v@example.com']]) {
    reset();
    const res = mkRes();
    await resend(mkReq({ email, mfaResendToken: mintMfaResendToken('u-victim', 'v@example.com', 'client') }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 0);
    assert.equal(sent.length, 0);
  }
});

test('resend-client-mfa: token for a user that no longer has MFA -> 404, nothing sent', async () => {
  reset();
  const res = mkRes();
  await resend(mkReq({ mfaResendToken: mintMfaResendToken('ghost', 'g@example.com', 'client') }), res);
  assert.equal(res.statusCode, 404);
  assert.equal(sent.length, 0);
  assert.equal(writes().length, 0);
});

test('resend-client-mfa still sits behind mfaVerifyLimiter (rate limit intact)', () => {
  const st = layerFor(mfaRouter, 'post', '/resend-client-mfa').route.stack;
  assert.equal(st.length, 2);
  assert.equal(st[0].handle.name, 'mfaVerifyLimiter');
});

test('send-mfa-code: runs authMiddleware first, then the limiter', () => {
  const st = layerFor(mfaRouter, 'post', '/send-mfa-code').route.stack;
  assert.equal(st.length, 3);
  assert.equal(st[0].handle, authMiddleware);
  assert.equal(st[1].handle.name, 'mfaVerifyLimiter');
});

test('send-mfa-code: anonymous request is rejected by authMiddleware (401)', async () => {
  const res = mkRes();
  let nexted = false;
  await authMiddleware({ cookies: {}, headers: {}, path: '/send-mfa-code', body: { userId: 'victim' } }, res, () => { nexted = true; });
  assert.equal(res.statusCode, 401);
  assert.equal(nexted, false);
});

test('send-mfa-code: foreign body userId -> 403; employee session -> 403; no DB, no send', async () => {
  for (const [body, user] of [
    [{ userId: 'victim' }, { id: 'me', userType: 'client' }],
    [{}, { id: 'e1', userType: 'employee' }]
  ]) {
    reset();
    const res = mkRes();
    await sendCode(mkReq(body, { user }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 0);
    assert.equal(sent.length, 0);
  }
});

test('send-mfa-code: signed-in client sends to own account only (body userId absent or equal)', async () => {
  for (const body of [{}, { userId: 'me' }]) {
    reset();
    const res = mkRes();
    await sendCode(mkReq(body, { user: { id: 'me', userType: 'client' } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], 'me@example.com');
    assert.equal(writes()[0].params[0], 'me');
  }
});

for (const [name, router, path] of [
  ['magicLink /client-login', magicLinkRouter, '/client-login'],
  ['session /login', sessionRouter, '/login']
]) {
  test(`${name}: returns mfaResendToken only after the password check succeeds`, async () => {
    reset();
    const ok = mkRes();
    await handlerFor(router, 'post', path)(mkReq({ email: 'v@example.com', password: PASSWORD }), ok);
    assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.requiresMfa, true);
    assert.deepEqual(verifyMfaResendToken(ok.body.mfaResendToken, 'client'),
      { userId: 'u-victim', email: 'v@example.com', userType: 'client' });
    assert.equal(sent.length, 1, 'first code is issued by the login step itself');
  });

  test(`${name}: wrong password returns no token and sends nothing`, async () => {
    reset();
    const bad = mkRes();
    await handlerFor(router, 'post', path)(mkReq({ email: 'v@example.com', password: 'Wr0ng!Passw0rd#9' }), bad);
    assert.notEqual(bad.statusCode, 200);
    assert.equal(bad.body?.mfaResendToken, undefined);
    assert.equal(sent.length, 0);
  });
}
