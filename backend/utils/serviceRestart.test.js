import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import commandsRouter from '../routes/agents/commands.js';
import { permissionService } from '../services/permissionService.js';
import { isValidRestartParams, withServiceRestart, setServiceRestartEnabled } from './serviceRestart.js';

const layer = commandsRouter.stack.find(
  (l) => l.route && l.route.path === '/:agent_id/commands' && l.route.methods.post
);
const handler = layer.route.stack[layer.route.stack.length - 1].handle;

let calls;
let granted;
let asked;
let device; // row returned for the device lookup, or null
let duplicate;

async function fakeQuery(text, params) {
  calls.push({ text, params });
  if (/FROM agent_devices/.test(text)) return { rows: device ? [device] : [] };
  if (/INSERT INTO agent_commands/.test(text)) return { rows: duplicate ? [] : [{ id: params[0] }] };
  if (/row_hash FROM agent_action_audit/.test(text)) return { rows: [] };
  if (/now\(\) AT TIME ZONE/.test(text)) return { rows: [{ now: '2026-12-12 10:00:00' }] };
  if (/INSERT INTO agent_action_audit/.test(text)) return { rows: [{ id: 1 }] };
  return { rows: [] };
}

before(() => {
  mock.method(console, 'log', () => {});
  mock.method(console, 'error', () => {});
  mock.method(pg.Pool.prototype, 'query', fakeQuery);
  mock.method(pg.Pool.prototype, 'connect', async () => ({ query: fakeQuery, release() {} }));
  mock.method(permissionService, 'checkPermission', async (id, key) => {
    asked.push([id, key]);
    return granted;
  });
});
after(() => mock.restoreAll());
beforeEach(() => {
  calls = []; asked = []; granted = true; duplicate = false;
  device = { service_restart_enabled: true, business_id: 'b1', device_name: 'pc' };
});

const CLIENT = { id: 'u1', role: 'client', userType: 'client', business_id: 'b1' };
const STAFF = { id: 'e1', role: 'manager', userType: 'employee' };

async function post(user, body) {
  const res = {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  await handler({ params: { agent_id: 'a1' }, body, user }, res);
  return res;
}
const inserts = () => calls.filter((c) => /INSERT INTO agent_commands/.test(c.text));
const restart = (command_params) => ({ command_type: 'restart_service', command_params });

test('a client account is refused and nothing is stored', async () => {
  const res = await post(CLIENT, restart({ service: 'nginx' }));
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, 'PERMISSION_DENIED');
  assert.equal(inserts().length, 0);
  assert.equal(calls.length, 0);
});

test('staff without execute.service_restart.enable are refused', async () => {
  granted = false;
  const res = await post(STAFF, restart({ service: 'nginx' }));
  assert.equal(res.statusCode, 403);
  assert.deepEqual(asked, [['e1', 'execute.service_restart.enable']]);
  assert.equal(inserts().length, 0);
});

test('invalid parameters are refused with 400 and nothing is stored', async () => {
  const bad = [
    undefined, null, 'nginx', ['nginx'], {}, { service: '' }, { service: 5 }, { service: ['a'] }, { service: null },
    { service: 'a'.repeat(129) }, { service: '-rf' }, { service: 'x; rm -rf /' }, { service: 'x && id' },
    { service: '$(id)' }, { service: 'a`b`' }, { service: 'a|b' }, { service: 'a\nb' }, { service: 'a\u0000b' },
    { service: ' nginx' }, { service: 'nginx ' }, { service: 'a  b' }, { service: '../etc' }, { service: 'a/b' },
    { service: 'nginx', extra: 1 }, { service: 'nginx', args: ['--now'] }, { Service: 'nginx' },
  ];
  for (const p of bad) {
    const res = await post(STAFF, restart(p));
    assert.equal(res.statusCode, 400, JSON.stringify(p));
    assert.equal(res.body.code, 'INVALID_COMMAND_PARAMS');
  }
  assert.equal(inserts().length, 0);
});

test('plain service names are accepted by the validator', () => {
  for (const s of ['nginx', 'ssh.service', 'user@1000.service', 'Print Spooler', 'a-b_c:d.e', 'x-']) {
    assert.equal(isValidRestartParams({ service: s }), true, s);
  }
});

test('switch off: 409 SERVICE_RESTART_DISABLED and nothing stored', async () => {
  device.service_restart_enabled = false;
  const res = await post(STAFF, restart({ service: 'nginx' }));
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'SERVICE_RESTART_DISABLED');
  assert.equal(inserts().length, 0);
});

test('unknown device: 404 and nothing stored', async () => {
  device = null;
  const res = await post(STAFF, restart({ service: 'nginx' }));
  assert.equal(res.statusCode, 404);
  assert.equal(inserts().length, 0);
});

test('happy path inserts exactly one auto-approved row with rebuilt params and audits it', async () => {
  const res = await post(STAFF, restart({ service: 'nginx' }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, 'pending');
  assert.equal(inserts().length, 1);
  const p = inserts()[0].params;
  assert.equal(p[1], 'a1');
  assert.equal(p[2], 'restart_service');
  assert.deepEqual(JSON.parse(p[3]), { service: 'nginx' });
  assert.equal(p[4], 'e1');
  assert.equal(p[0], res.body.data.command_id);
  assert.equal(calls.filter((c) => /INSERT INTO agent_action_audit/.test(c.text)).length, 1);
});

test('a second open restart of the same service: 409 BUSY', async () => {
  duplicate = true;
  const res = await post(STAFF, restart({ service: 'nginx' }));
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'BUSY');
});

test('staff payload carries the switch, client payload does not', () => {
  assert.equal(withServiceRestart({ service_restart_enabled: true, id: 1 }, true).serviceRestartEnabled, true);
  const c = withServiceRestart({ service_restart_enabled: true, id: 1 }, false);
  assert.deepEqual(c, { id: 1 });
});

test('switch: non-boolean refused, unknown device 404, change audited with before/after', async () => {
  const base = { deviceId: 'a1', employeeId: 'e1', sourceIp: '1.1.1.1', userAgent: 'ua' };
  assert.equal((await setServiceRestartEnabled({ ...base, enabled: 'true' })).status, 400);
  device = null;
  assert.equal((await setServiceRestartEnabled({ ...base, enabled: true })).status, 404);
  device = { service_restart_enabled: false, business_id: 'b1', device_name: 'pc' };
  calls = [];
  const res = await setServiceRestartEnabled({ ...base, enabled: true });
  assert.equal(res.status, 200);
  assert.ok(calls.some((c) => /UPDATE agent_devices SET service_restart_enabled/.test(c.text) && c.params[1] === true));
  const audit = calls.find((c) => /INSERT INTO agent_action_audit/.test(c.text));
  assert.deepEqual(JSON.parse(audit.params[6]), { device_name: 'pc', before: false, after: true });
});
