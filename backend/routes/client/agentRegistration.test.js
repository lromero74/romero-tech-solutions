// Client self-service agent registration tokens. Real router on a stubbed pg Pool
// (no database is contacted).
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const calls = [];
const state = {};
function reset() {
  calls.length = 0;
  Object.assign(state, { fail: false, role: 'client', devicesAllowed: 3, deviceCount: 1, reuse: [], capCount: 0 });
}
reset();

mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
  const s = String(sql);
  calls.push({ s, params });
  if (/FROM employees e/.test(s)) return { rows: [] };               // requireRole: not an employee
  if (/SELECT role FROM users/.test(s)) return { rows: [{ role: state.role }] };
  if (/SELECT devices_allowed FROM users/.test(s)) {
    if (state.fail) throw new Error('SECRET-DB-DETAIL');
    return { rows: [{ devices_allowed: state.devicesAllowed }] };
  }
  if (false) return { rows: [{ devices_allowed: state.devicesAllowed }] };
  if (/FROM agent_devices/.test(s)) return { rows: [{ count: String(state.deviceCount) }] };
  if (/SELECT token, expires_at FROM agent_registration_tokens/.test(s)) return { rows: state.reuse };
  if (/SELECT COUNT\(\*\) AS count FROM agent_registration_tokens/.test(s)) return { rows: [{ count: String(state.capCount) }] };
  if (/INSERT INTO agent_registration_tokens/.test(s)) return { rows: [{ token: params[0], expires_at: params[3] }] };
  return { rows: [], rowCount: 0 };
});

const logged = [];
for (const m of ['log', 'warn', 'error', 'info', 'debug']) {
  mock.method(console, m, (...a) => { logged.push(a); });
}

const { default: router } = await import('./agentRegistration.js');
const { logger } = await import('../../utils/logger.js');
for (const m of ['error', 'warn', 'info', 'debug', 'log']) {
  if (typeof logger[m] === 'function') mock.method(logger, m, (...a) => { logged.push(a); });
}

async function call(method, path, { user, body } = {}) {
  const layer = router.stack.find(l => l.route && l.route.path === path && l.route.methods[method]);
  const req = { user, body: body || {}, params: {}, query: {} };
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  for (const l of layer.route.stack) {
    let nexted = false;
    await l.handle(req, res, () => { nexted = true; });
    if (!nexted) break;
  }
  return res;
}
const client = { id: 'u1', email: 'c@x.y', role: 'client', business_id: 'b1' };
const inserts = () => calls.filter(c => /INSERT INTO agent_registration_tokens/.test(c.s));
beforeEach(() => { reset(); logged.length = 0; });

test('router exposes exactly POST /tokens and GET /status', () => {
  const routes = router.stack.filter(l => l.route).map(l => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`).sort();
  assert.deepEqual(routes, ['GET /status', 'POST /tokens']);
});

test('happy path mints a token scoped to session business', async () => {
  const res = await call('post', '/tokens', { user: client });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.match(res.body.data.token, /^[0-9a-f]{64}$/);
  assert.equal(res.body.data.devicesAllowed, 3);
  assert.equal(res.body.data.deviceCount, 1);
  const ins = inserts();
  assert.equal(ins.length, 1);
  const p = ins[0].params; // token, business_id, user_id, expires_at
  assert.equal(p[1], 'b1');
  assert.equal(p[2], 'u1');
  assert.match(ins[0].s, /created_by,[\s\S]*created_by_user_id/);
  assert.match(ins[0].s, /NULL/);
  const ms = new Date(p[3]).getTime() - Date.now();
  assert.ok(Math.abs(ms - 24 * 3600e3) < 60e3, '24h expiry');
});

test('body business_id / service_location_id are ignored', async () => {
  await call('post', '/tokens', { user: client, body: { business_id: 'EVIL', service_location_id: 'EVILLOC' } });
  const p = inserts()[0].params;
  assert.ok(!p.includes('EVIL') && !p.includes('EVILLOC'));
  assert.equal(p[1], 'b1');
});

test('non-client role -> 403, no insert', async () => {
  state.role = 'technician';
  const res = await call('post', '/tokens', { user: { ...client, role: 'technician' } });
  assert.equal(res.statusCode, 403);
  assert.equal(inserts().length, 0);
});

test('no business_id -> 403, no insert', async () => {
  const res = await call('post', '/tokens', { user: { ...client, business_id: null } });
  assert.equal(res.statusCode, 403);
  assert.equal(inserts().length, 0);
});

test('device limit reached -> 403 DEVICE_LIMIT_REACHED, no insert', async () => {
  state.deviceCount = 3;
  const res = await call('post', '/tokens', { user: client });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'DEVICE_LIMIT_REACHED');
  assert.equal(res.body.devicesAllowed, 3);
  assert.equal(res.body.deviceCount, 3);
  assert.equal(inserts().length, 0);
});

test('existing token with >2h left is reused, no insert', async () => {
  const exp = new Date(Date.now() + 5 * 3600e3);
  state.reuse = [{ token: 'a'.repeat(64), expires_at: exp }];
  const res = await call('post', '/tokens', { user: client });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.token, 'a'.repeat(64));
  assert.equal(inserts().length, 0);
  const sel = calls.find(c => /SELECT token, expires_at FROM agent_registration_tokens/.test(c.s));
  assert.match(sel.s, /created_by_user_id = \$1/);
  assert.match(sel.s, /is_used = false/);
});

test('cap of 5 unused client tokens per business -> 429 TOO_MANY_TOKENS', async () => {
  state.capCount = 5;
  const res = await call('post', '/tokens', { user: client });
  assert.equal(res.statusCode, 429);
  assert.equal(res.body.code, 'TOO_MANY_TOKENS');
  assert.equal(inserts().length, 0);
});

test('GET /status returns counts scoped to business', async () => {
  const res = await call('get', '/status', { user: client });
  assert.deepEqual(res.body, { success: true, data: { devicesAllowed: 3, deviceCount: 1 } });
  assert.ok(calls.some(c => /FROM agent_devices/.test(c.s) && c.params[0] === 'b1'));
  assert.equal(inserts().length, 0);
});

test('token value is never logged; 500 is generic', async () => {
  await call('post', '/tokens', { user: client });
  const tok = inserts()[0].params[0];
  assert.ok(!JSON.stringify(logged).includes(tok), 'token leaked to logs');
  state.fail = true;
  const res = await call('post', '/tokens', { user: client });
  assert.equal(res.statusCode, 500);
  assert.ok(!JSON.stringify(res.body).includes('SECRET-DB-DETAIL'));
});
