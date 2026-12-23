// Cognito JWT verification is gone: every token, dotted or not, is validated as
// a backend session token.
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.AWS_USER_POOL_ID = 'us-east-1_AbCdEfGhI';
process.env.AWS_USER_POOL_CLIENT_ID = 'retired-client';

const { unifiedAuthMiddleware } = await import('./unifiedAuthMiddleware.js');
const { sessionService } = await import('../services/sessionService.js');

afterEach(() => mock.restoreAll());

function makeRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('a dotted bearer token goes straight to session validation', async () => {
  mock.method(console, 'log', () => {});
  const errors = mock.method(console, 'error', () => {});
  const validate = mock.method(sessionService, 'validateSession', async () => null);
  const res = makeRes();
  let nexted = false;

  await unifiedAuthMiddleware(
    { path: '/x', cookies: {}, headers: { authorization: 'Bearer aaa.bbb.ccc' } },
    res,
    () => { nexted = true; }
  );

  assert.deepEqual(validate.mock.calls.map((c) => c.arguments), [['aaa.bbb.ccc']]);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'INVALID_SESSION');
  assert.equal(nexted, false);
  // No JWT verification is attempted (it used to log a failure first).
  assert.equal(errors.mock.callCount(), 0);
});

test('a request with no token is rejected without touching sessions', async () => {
  mock.method(console, 'log', () => {});
  mock.method(console, 'warn', () => {});
  const validate = mock.method(sessionService, 'validateSession', async () => null);
  const res = makeRes();

  await unifiedAuthMiddleware({ path: '/x', cookies: {}, headers: {} }, res, () => {});

  assert.equal(res.body.code, 'NO_TOKEN');
  assert.equal(validate.mock.callCount(), 0);
});
