// Each password handler must request the complexity policy of the account whose
// password is being set. Real helpers run on a stubbed pg Pool (no database).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const { default: jwt } = await import('jsonwebtoken');

const policyRequests = [];
let resetIsClient = true;

mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
  const s = String(sql);
  if (/FROM password_complexity_requirements/.test(s)) {
    policyRequests.push(params[0]);
    // abcdef12 satisfies this (client-style) policy only; it is the only row returned
    return { rows: [{ id: 1, min_length: 6, max_length: 128, require_uppercase: false,
      require_lowercase: true, require_numbers: true, require_special_characters: false,
      prevent_common_passwords: true, prevent_user_info_in_password: true }] };
  }
  if (/SELECT user_id, email, expires_at, used FROM password_reset_tokens/.test(s)) {
    return { rows: [{ user_id: 'u1', email: 'a@b.c', expires_at: new Date(Date.now() + 3600e3), used: false }] };
  }
  if (/FROM users u\s+LEFT JOIN businesses/.test(s)) {
    return { rows: [{ id: 'u1', email: 'a@b.c', first_name: 'Zed', last_name: 'Qux', role: 'client' }] };
  }
  if (/SELECT email, first_name, last_name FROM employees/.test(s)) {
    return { rows: resetIsClient ? [] : [{ email: 'e@b.c', first_name: 'Zed', last_name: 'Qux' }] };
  }
  if (/SELECT email, first_name, last_name FROM users/.test(s)) {
    return { rows: [{ email: 'a@b.c', first_name: 'Zed', last_name: 'Qux' }] };
  }
  if (/UPDATE password_reset_tokens SET used = TRUE/.test(s)) return { rows: [], rowCount: 1 };
  return { rows: [], rowCount: 0 };
});

const { default: passwordRouter } = await import('./password.js');
const handlerFor = (path) => {
  const layer = passwordRouter.stack.find(l => l.route && l.route.path === path);
  return layer.route.stack[layer.route.stack.length - 1].handle;
};
const mkRes = () => ({
  statusCode: 200, body: null,
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; },
  cookie() {}
});

test('claim-setup-invite validates against the CLIENT policy', async () => {
  policyRequests.length = 0;
  const token = jwt.sign({ type: 'client_setup_invite', userId: 'u1', email: 'a@b.c' }, process.env.JWT_SECRET);
  const res = mkRes();
  await handlerFor('/claim-setup-invite')(
    { body: { token, newPassword: 'abcdef12' }, get: () => 'ua', ip: '1.1.1.1', connection: {}, socket: {} }, res);
  assert.equal(policyRequests[0], 'client'); // first request = the validation
  assert.notEqual(res.body?.message, 'Password does not meet complexity requirements');
});

test('reset-password for a client account requests the client policy', async () => {
  policyRequests.length = 0;
  resetIsClient = true;
  await handlerFor('/reset-password')({ body: { email: 'a@b.c', resetCode: '123456', newPassword: 'abcdef12' }, get: () => 'ua', ip: '1.1.1.1' }, mkRes());
  assert.equal(policyRequests[0], 'client');
});

test('reset-password for an employee account requests the employee policy', async () => {
  policyRequests.length = 0;
  resetIsClient = false;
  await handlerFor('/reset-password')({ body: { email: 'e@b.c', resetCode: '123456', newPassword: 'abcdef12' }, get: () => 'ua', ip: '1.1.1.1' }, mkRes());
  assert.equal(policyRequests[0], 'employee');
});
