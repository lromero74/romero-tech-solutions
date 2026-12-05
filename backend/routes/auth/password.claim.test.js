// /claim-setup-invite must claim the invite atomically BEFORE writing the password.
// Real helpers run on a stubbed pg Pool (no database is contacted).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const { default: jwt } = await import('jsonwebtoken');

const log = [];
let claimRowCount = 1;

mock.method(pg.Pool.prototype, 'query', async function (sql) {
  const s = String(sql);
  log.push(s);
  if (/SELECT user_id, email, expires_at, used FROM password_reset_tokens/.test(s)) {
    return { rows: [{ user_id: 'u1', email: 'a@b.c', expires_at: new Date(Date.now() + 3600e3), used: false }] };
  }
  if (/FROM users u\s+LEFT JOIN businesses/.test(s)) {
    return { rows: [{ id: 'u1', email: 'a@b.c', first_name: 'A', last_name: 'B', role: 'client' }] };
  }
  if (/UPDATE password_reset_tokens SET used = TRUE/.test(s)) {
    return { rows: [], rowCount: claimRowCount };
  }
  if (/COUNT\(\*\) as session_count/.test(s)) return { rows: [{ session_count: 0 }], rowCount: 1 };
  return { rows: [], rowCount: 0 };
});

const { default: passwordRouter } = await import('./password.js');
const layer = passwordRouter.stack.find(l => l.route && l.route.path === '/claim-setup-invite');
const handler = layer.route.stack[layer.route.stack.length - 1].handle;

async function claim() {
  log.length = 0;
  const token = jwt.sign({ type: 'client_setup_invite', userId: 'u1', email: 'a@b.c' }, process.env.JWT_SECRET);
  const res = {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    cookie() {}
  };
  await handler({ body: { token, newPassword: 'Xk9#mP2$vL7qZw!' }, get: () => 'ua', ip: '1.1.1.1', connection: {}, socket: {} }, res);
  return res;
}

test('losing a concurrent claim (rowCount 0) -> 400 and password is NOT written', async () => {
  claimRowCount = 0;
  const res = await claim();
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, 'This invitation link has already been used.');
  assert.ok(!log.some(s => /UPDATE users SET password_hash/.test(s)), 'no password write');
});

test('claim UPDATE is conditional on used = FALSE', async () => {
  claimRowCount = 0;
  await claim();
  const upd = log.find(s => /UPDATE password_reset_tokens SET used = TRUE/.test(s));
  assert.match(upd, /used = FALSE/);
});

test('winning claim marks used BEFORE writing the password hash', async () => {
  claimRowCount = 1;
  await claim();
  const iClaim = log.findIndex(s => /UPDATE password_reset_tokens SET used = TRUE/.test(s));
  const iPw = log.findIndex(s => /UPDATE users SET password_hash/.test(s));
  assert.ok(iClaim >= 0 && iPw >= 0, 'both statements ran');
  assert.ok(iClaim < iPw, 'claim must precede password write');
});
