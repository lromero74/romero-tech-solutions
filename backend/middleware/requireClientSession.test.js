import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireClientSession } from './requireClientSession.js';

function makeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
const BODY = { success: false, message: 'This endpoint is for client sessions only.', code: 'CLIENT_SESSION_REQUIRED' };

test('client session passes through', () => {
  let called = false;
  const res = makeRes();
  requireClientSession({ user: { id: 'u', userType: 'client' } }, res, () => { called = true; });
  assert.equal(called, true);
  assert.equal(res.statusCode, 200);
});

test('employee session is rejected with 403', () => {
  let called = false;
  const res = makeRes();
  requireClientSession({ user: { id: 'e', userType: 'employee' } }, res, () => { called = true; });
  assert.equal(called, false);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, BODY);
});

test('missing user or missing userType is rejected (fail closed)', () => {
  for (const req of [{}, { user: {} }, { user: { userType: 'CLIENT' } }]) {
    let called = false;
    const res = makeRes();
    requireClientSession(req, res, () => { called = true; });
    assert.equal(called, false);
    assert.equal(res.statusCode, 403);
    assert.deepEqual(res.body, BODY);
  }
});
