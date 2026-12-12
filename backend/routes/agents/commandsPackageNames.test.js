import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import commandsRouter from './commands.js';
import { permissionService } from '../../services/permissionService.js';

// Drive the real POST handler (skipping authMiddleware) and intercept the
// database at pg.Pool.prototype.query, so no DB is needed.
const layer = commandsRouter.stack.find(
  l => l.route && l.route.path === '/:agent_id/commands' && l.route.methods.post
);
const handler = layer.route.stack[layer.route.stack.length - 1].handle;

let calls;

before(() => {
  mock.method(console, 'log', () => {});
  mock.method(console, 'error', () => {});
  mock.method(permissionService, 'checkPermission', async () => true);
  mock.method(pg.Pool.prototype, 'query', async (text, params) => {
    calls.push({ text, params });
    if (/FROM agent_devices/.test(text)) return { rows: [{ id: 'a1', business_id: 'b1' }] };
    return { rows: [] };
  });
});

after(() => mock.restoreAll());
beforeEach(() => { calls = []; });

async function post(body) {
  const res = {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }
  };
  await handler({ params: { agent_id: 'a1' }, body, user: { id: 'e1', role: 'admin' } }, res);
  return res;
}

const inserts = () => calls.filter(c => /INSERT INTO agent_commands/.test(c.text));

test('malicious package name -> 400 INVALID_PACKAGE_NAMES and no query at all', async () => {
  const res = await post({
    command_type: 'update_packages',
    command_params: { manager: 'apt', scope: 'selected', packages: ['curl', 'x; rm -rf /'] }
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'INVALID_PACKAGE_NAMES');
  assert.equal(res.body.success, false);
  assert.match(res.body.message, /^Invalid package names: /);
  assert.equal(inserts().length, 0);
  assert.equal(calls.length, 0);
});

test('valid selected request still inserts unchanged params', async () => {
  const params = { manager: 'apt', scope: 'selected', packages: ['curl', 'libssl3:amd64'] };
  const res = await post({ command_type: 'update_packages', command_params: params });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(inserts().length, 1);
  assert.deepEqual(JSON.parse(inserts()[0].params[3]), params);
});

test("scope 'all' strips packages before storing", async () => {
  const res = await post({
    command_type: 'update_packages',
    command_params: { manager: 'apt', scope: 'all', packages: ['x; evil'] }
  });
  assert.equal(res.statusCode, 200);
  assert.equal(inserts().length, 1);
  assert.deepEqual(JSON.parse(inserts()[0].params[3]), { manager: 'apt', scope: 'all', packages: [] });
});

test('other command types are unaffected', async () => {
  const params = { anything: ['x; evil', 5], scope: 'selected' };
  const res = await post({ command_type: 'get_system_info', command_params: params });
  assert.equal(res.statusCode, 200);
  assert.equal(inserts().length, 1);
  assert.deepEqual(JSON.parse(inserts()[0].params[3]), params);
});

test('array / null / missing command_params for update_packages -> 400 INVALID_COMMAND_PARAMS', async () => {
  for (const command_params of [[], ['curl'], null, undefined, 'str']) {
    calls = [];
    const res = await post({ command_type: 'update_packages', command_params });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'INVALID_COMMAND_PARAMS');
    assert.equal(calls.length, 0);
  }
});
