// Adversarial review, majors 5-6: the cookie-CSRF wrapper exempted ANY
// Authorization header value (even junk), and no test exercised the real
// validation chain. These tests drive the actual factories + a real
// csrf-csrf instance: forgeries are blocked, Bearer callers pass, GETs skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doubleCsrf } from 'csrf-csrf';
import {
  createMethodBasedCsrfProtection,
  createCookieCsrfProtection,
  createConditionalCsrfProtection,
} from './csrfProtection.js';

const CSRF_COOKIE = 'test-csrf';

const { generateCsrfToken, doubleCsrfProtection } = doubleCsrf({
  getSecret: () => 'test-only-secret-that-is-long-enough-for-csrf-csrf-0123456789',
  getSessionIdentifier: () => 'test-session',
  cookieName: CSRF_COOKIE,
  getTokenFromRequest: (req) => req.headers['x-csrf-token'],
});

const methodBased = createMethodBasedCsrfProtection(doubleCsrfProtection);
const cookieBased = createCookieCsrfProtection(methodBased);

function makeReq({ method = 'POST', headers = {}, cookies = {}, path = '/x' } = {}) {
  return {
    method,
    headers: { ...headers },
    cookies: { ...cookies },
    path,
    ip: '127.0.0.1',
    get: (h) => (String(h).toLowerCase() === 'user-agent' ? 'test-agent' : undefined),
  };
}

function makeRes() {
  const res = {
    statusCode: 200,
    body: undefined,
    cookiesSet: {},
    status(c) { res.statusCode = c; return res; },
    json(b) { res.body = b; return res; },
    cookie(n, v) { res.cookiesSet[n] = v; return res; },
  };
  return res;
}

// Whatever the validator does on failure (403 response or next(err)), the
// outcome records it. First signal wins.
function run(mw, req, res) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (o) => { if (!settled) { settled = true; resolve(o); } };
    const next = (err) => done({ next: true, err });
    for (const m of ['json']) {
      const orig = res[m].bind(res);
      res[m] = (b) => { const r = orig(b); done({ next: false, status: res.statusCode }); return r; };
    }
    try {
      const r = mw(req, res, next);
      if (r && typeof r.catch === 'function') r.catch((err) => done({ next: true, err }));
    } catch (err) {
      done({ next: true, err });
    }
  });
}

function mintPair() {
  const genReq = makeReq({ method: 'GET' });
  const genRes = makeRes();
  const token = generateCsrfToken(genReq, genRes);
  return { token, cookie: genRes.cookiesSet[CSRF_COOKIE] };
}

test('GET skips validation without touching the CSRF validator', async () => {
  let innerRan = false;
  const strict = createMethodBasedCsrfProtection(() => { innerRan = true; });
  const out = await run(strict, makeReq({ method: 'GET' }), makeRes());
  assert.equal(out.next, true);
  assert.equal(out.err, undefined);
  assert.equal(innerRan, false);
});

test('POST without any token is blocked', async () => {
  const out = await run(cookieBased, makeReq(), makeRes());
  assert.ok(out.status === 403 || out.err, `expected a block, got ${JSON.stringify({ status: out.status, err: String(out.err) })}`);
});

test('POST with a junk Authorization header is NOT exempt', async () => {
  const out = await run(
    cookieBased,
    makeReq({ headers: { authorization: 'garbage' } }),
    makeRes()
  );
  assert.ok(out.status === 403 || out.err, 'junk header must not skip CSRF');
});

test('POST with an empty Bearer token is NOT exempt', async () => {
  const out = await run(
    cookieBased,
    makeReq({ headers: { authorization: 'Bearer ' } }),
    makeRes()
  );
  assert.ok(out.status === 403 || out.err, 'empty Bearer must not skip CSRF');
});

test('POST with a Bearer token is exempt without touching the validator', async () => {
  let innerRan = false;
  const exempt = createCookieCsrfProtection(createMethodBasedCsrfProtection(() => { innerRan = true; }));
  const out = await run(
    exempt,
    makeReq({ headers: { authorization: 'Bearer real-jwt' } }),
    makeRes()
  );
  assert.equal(out.next, true);
  assert.equal(out.err, undefined);
  assert.equal(innerRan, false);
});

test('POST with a valid token+cookie pair passes the real validator', async () => {
  const { token, cookie } = mintPair();
  assert.ok(token && cookie, 'setup must mint a pair');
  const out = await run(
    cookieBased,
    makeReq({ headers: { 'x-csrf-token': token }, cookies: { [CSRF_COOKIE]: cookie } }),
    makeRes()
  );
  assert.equal(out.err, undefined);
  assert.equal(out.next, true);
});

test('conditional wrapper skips pre-auth endpoints, guards the rest', async () => {
  const conditional = createConditionalCsrfProtection(doubleCsrfProtection);
  const skipped = await run(
    conditional,
    makeReq({ path: '/login', headers: { authorization: 'junk' } }),
    makeRes()
  );
  assert.equal(skipped.next, true);
  assert.equal(skipped.err, undefined);
  const guarded = await run(conditional, makeReq({ path: '/profile' }), makeRes());
  assert.ok(guarded.status === 403 || guarded.err, 'non-pre-auth POST must validate');
});
