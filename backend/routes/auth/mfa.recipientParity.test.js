// Bug: the first client login MFA code went to `mfa_email || email` but
// POST /resend-client-mfa emailed users.email only. All three paths now use
// resolveClientMfaRecipient. Client login MFA is email-only on every path
// (mfa_method/SMS belongs to the signed-in /send-mfa-code), so there is no SMS
// rule to diverge on; the guard below asserts none of the three paths sends SMS.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-mfa-recipient';

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import pg from 'pg';

let row = {};
mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
  const s = String(sql);
  if (/FROM users u\s+WHERE u\.id = \$1 AND u\.mfa_enabled = true/.test(s)) {
    return { rows: params[0] === row.id ? [row] : [] };
  }
  if (/SELECT language_preference FROM users/.test(s)) return { rows: [{ language_preference: 'en' }] };
  return { rows: [], rowCount: 1 };
});

const { emailService } = await import('../../services/emailService.js');
const sent = [];
mock.method(emailService, 'sendClientMfaEmail', async (...a) => { sent.push(a); return true; });
const { mintMfaResendToken } = await import('../../utils/mfaResendToken.js');
const { resolveClientMfaRecipient } = await import('../../utils/mfaUtils.js');
const { default: mfaRouter } = await import('./mfa.js');

const resend = mfaRouter.stack.find(l => l.route && l.route.path === '/resend-client-mfa' && l.route.methods.post)
  .route.stack.at(-1).handle;
const mkRes = () => ({ statusCode: 200, body: null,
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const base = { id: 'u1', email: 'acct@example.com', first_name: 'A', last_name: 'B', mfa_enabled: true, is_test_account: false };

test('helper: dedicated mfa_email wins; null/empty/whitespace/non-string fall back to email', () => {
  assert.equal(resolveClientMfaRecipient({ ...base, mfa_email: 'mfa@example.com' }), 'mfa@example.com');
  for (const m of [null, undefined, '', '   ', 42, {}]) {
    assert.equal(resolveClientMfaRecipient({ ...base, mfa_email: m }), 'acct@example.com');
  }
});

test('resend goes to mfa_email when set (same as initial send)', async () => {
  row = { ...base, mfa_email: 'mfa@example.com' };
  sent.length = 0;
  const res = mkRes();
  await resend({ body: { mfaResendToken: mintMfaResendToken('u1', 'acct@example.com', 'client') }, ip: '1.1.1.1' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], 'mfa@example.com');
});

test('resend falls back to account email without mfa_email', async () => {
  row = { ...base, mfa_email: null };
  sent.length = 0;
  const res = mkRes();
  await resend({ body: { mfaResendToken: mintMfaResendToken('u1', 'acct@example.com', 'client') }, ip: '1.1.1.1' }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(sent[0][0], 'acct@example.com');
});

test('source guard: all three client MFA paths use the shared helper; none re-implements it or sends SMS', () => {
  const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
  const files = { magicLink: read('./magicLink.js'), session: read('./session.js'), mfa: read('./mfa.js') };
  for (const [name, src] of Object.entries(files)) {
    assert.ok(/resolveClientMfaRecipient\(user\)/.test(src), `${name} must call the helper`);
    assert.ok(!/mfa_email\s*\|\|/.test(src), `${name} must not re-implement mfa_email || email`);
    assert.ok(!/sendMfaEmail\(\s*user\.(mfa_)?email\b/.test(src), `${name} must not email a raw user address`);
  }
  // exactly one definition
  const utils = read('../../utils/mfaUtils.js');
  assert.equal((utils.match(/export function resolveClientMfaRecipient/g) || []).length, 1);
  // client login/resend paths are email-only: no SMS in the resend handler
  const resendBody = files.mfa.slice(files.mfa.indexOf("'/resend-client-mfa'"), files.mfa.indexOf('// SMS MFA Endpoints'));
  assert.ok(!/sendMfaCode|sendSMS|phone/i.test(resendBody));
});
