// Security regression: verify-phone, confirm-phone, update-mfa-method and
// sms-stats used to be reachable with NO authentication and a body userId, so
// anyone with a CSRF token and a victim's id could downgrade the victim's MFA
// method or burn their SMS budget. Real handlers run on a stubbed pg Pool.

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const calls = [];
mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
  const s = String(sql);
  calls.push({ s, params });
  if (/SELECT phone_number, phone_verified FROM users/.test(s)) {
    return { rows: [{ phone_number: '+15551234567', phone_verified: true }] };
  }
  if (/SELECT first_name, language_preference FROM users/.test(s)) {
    return { rows: [{ first_name: 'Zed', language_preference: 'en' }] };
  }
  if (/FROM mfa_verification_codes/.test(s) && /SELECT/.test(s)) {
    return { rows: [{ id: 9, code: '123456', expires_at: new Date(Date.now() + 60e3), used_at: null, phone_number: '+15551234567' }] };
  }
  return { rows: [], rowCount: 1 };
});

const { smsService } = await import('../../services/smsService.js');
mock.method(smsService, 'sendPhoneVerification', async () => {});
const { authMiddleware } = await import('../../middleware/authMiddleware.js');
const { default: mfaRouter } = await import('./mfa.js');

const layerFor = (method, path) =>
  mfaRouter.stack.find(l => l.route && l.route.path === path && l.route.methods[method]);
const handlerFor = (method, path) => {
  const st = layerFor(method, path).route.stack;
  return st[st.length - 1].handle;
};
const mkRes = () => ({
  statusCode: 200, body: null,
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; }
});
const client = { id: 'me', userType: 'client', email: 'me@x.y' };
const mkReq = (body, user = client) => ({ body, user, ip: '9.9.9.9', get: () => 'ua', connection: {}, socket: {} });
const updatesTouching = () => calls.filter(c => /^\s*(UPDATE|INSERT)/i.test(c.s));

const routes = [
  ['post', '/verify-phone'],
  ['post', '/confirm-phone'],
  ['post', '/update-mfa-method'],
  ['get', '/sms-stats/:phoneNumber']
];

for (const [method, path] of routes) {
  test(`${method.toUpperCase()} ${path} runs authMiddleware first`, () => {
    const st = layerFor(method, path).route.stack;
    assert.ok(st.length >= 2, 'must have middleware before the handler');
    assert.equal(st[0].handle, authMiddleware);
  });

  test(`${method.toUpperCase()} ${path} rejects a request with no session token (401)`, async () => {
    const res = mkRes();
    let nexted = false;
    await authMiddleware({ cookies: {}, headers: {}, path, body: { userId: 'victim' } }, res, () => { nexted = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nexted, false);
  });
}

test('sms-stats additionally requires a staff permission', () => {
  const st = layerFor('get', '/sms-stats/:phoneNumber').route.stack;
  assert.equal(st.length, 3); // authMiddleware, requirePermission, handler
});

test('update-mfa-method: body userId of another user is rejected and nothing is written', async () => {
  calls.length = 0;
  const res = mkRes();
  await handlerFor('post', '/update-mfa-method')(mkReq({ userId: 'victim', mfaMethod: 'email' }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(updatesTouching().length, 0);
});

test('update-mfa-method: acts on the authenticated id when body userId is absent', async () => {
  calls.length = 0;
  const res = mkRes();
  await handlerFor('post', '/update-mfa-method')(mkReq({ mfaMethod: 'email' }), res);
  assert.equal(res.statusCode, 200);
  const upd = updatesTouching();
  assert.equal(upd.length, 1);
  assert.deepEqual(upd[0].params, ['email', 'me']);
});

test('update-mfa-method: matching body userId still works (flow unchanged)', async () => {
  calls.length = 0;
  const res = mkRes();
  await handlerFor('post', '/update-mfa-method')(mkReq({ userId: 'me', mfaMethod: 'sms' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(updatesTouching()[0].params, ['sms', 'me']);
});

test('update-mfa-method: invalid or non-string method is rejected (400)', async () => {
  for (const mfaMethod of ['none', { $ne: 1 }, ['email']]) {
    const res = mkRes();
    await handlerFor('post', '/update-mfa-method')(mkReq({ mfaMethod }), res);
    assert.equal(res.statusCode, 400);
  }
});

test('employee sessions cannot use the client-table actions (403)', async () => {
  for (const [path, body] of [
    ['/verify-phone', { phoneNumber: '+15551234567' }],
    ['/confirm-phone', { phoneNumber: '+15551234567', verificationCode: '123456' }],
    ['/update-mfa-method', { mfaMethod: 'email' }]
  ]) {
    calls.length = 0;
    const res = mkRes();
    await handlerFor('post', path)(mkReq(body, { id: 'e1', userType: 'employee' }), res);
    assert.equal(res.statusCode, 403, path);
    assert.equal(calls.length, 0, path);
  }
});

test('verify-phone: other user id rejected; own id sends the code to own account only', async () => {
  calls.length = 0;
  let res = mkRes();
  await handlerFor('post', '/verify-phone')(mkReq({ userId: 'victim', phoneNumber: '+15551234567' }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(calls.length, 0);

  res = mkRes();
  await handlerFor('post', '/verify-phone')(mkReq({ phoneNumber: '+15551234567' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(updatesTouching()[0].params[0], 'me');
});

test('confirm-phone: other user id rejected; own id confirms for own account only', async () => {
  calls.length = 0;
  let res = mkRes();
  await handlerFor('post', '/confirm-phone')(
    mkReq({ userId: 'victim', phoneNumber: '+15551234567', verificationCode: '123456' }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(calls.length, 0);

  res = mkRes();
  await handlerFor('post', '/confirm-phone')(
    mkReq({ phoneNumber: '+15551234567', verificationCode: '123456' }), res);
  assert.equal(res.statusCode, 200);
  const userUpdate = updatesTouching().find(c => /UPDATE users/.test(c.s));
  assert.deepEqual(userUpdate.params, ['+15551234567', 'me']);
});

test('confirm-phone: non-string code/phone is rejected (400)', async () => {
  const res = mkRes();
  await handlerFor('post', '/confirm-phone')(mkReq({ phoneNumber: '+15551234567', verificationCode: { $gt: '' } }), res);
  assert.equal(res.statusCode, 400);
});
