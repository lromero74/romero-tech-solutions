import { test } from 'node:test';
import assert from 'node:assert/strict';

// Pass-2 sweep, High: /api/uploads/* accepted anonymous file writes.
import router from './uploads.js';

function makeReqRes() {
  const req = {
    method: 'POST',
    url: '/logo',
    path: '/logo',
    headers: {},
    cookies: {},
    body: {},
  };
  const res = {
    statusCode: 200,
    body: null,
    status(c) { res.statusCode = c; return res; },
    json(b) { res.body = b; return res; },
  };
  return { req, res };
}

function handle(req, res) {
  return new Promise((resolve, reject) => {
    // A middleware that ends the response (401) never calls next(), so the
    // router's final handler may never fire: resolve on res.json too.
    let settled = false;
    const done = (err) => { if (!settled) { settled = true; err ? reject(err) : resolve(); } };
    res.json = ((orig) => (b) => { const r = orig(b); done(); return r; })(res.json);
    router.handle(req, res, done);
  });
}

test('POST /logo without any session is rejected, not stored', async () => {
  const { req, res } = makeReqRes();
  await handle(req, res);
  assert.equal(res.statusCode, 401);
  assert.match(JSON.stringify(res.body), /auth/i);
});

test('POST /profile without any session is rejected, not stored', async () => {
  const { req, res } = makeReqRes();
  req.path = '/profile';
  req.url = '/profile';
  await handle(req, res);
  assert.equal(res.statusCode, 401);
});
