import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import router from './automation.js';
import { permissionService } from '../services/permissionService.js';

const view = (r) => `view.automation_${r}.enable`;
const manage = (r) => `manage.automation_${r}.enable`;
const EXECUTE = 'execute.automation_policies.enable';
const ASSIGN = '/policies/:policy_id/assignments';

/** Every route the router has, with the permissions it must demand. */
const ROUTES = [
  ['get', '/categories', [view('scripts')]],
  ['get', '/scripts', [view('scripts')]],
  ['get', '/scripts/:script_id', [view('scripts')]],
  ['post', '/scripts', [manage('scripts')]],
  ['get', '/policies', [view('policies')]],
  ['get', '/policies/:policy_id', [view('policies')]],
  ['post', '/policies', [manage('policies')]],
  ['put', '/policies/:policy_id', [manage('policies')]],
  ['delete', '/policies/:policy_id', [manage('policies')]],
  ['get', '/businesses/:business_id/policies', [view('policies')]],
  ['get', ASSIGN, [view('policies')]],
  // Assigning a run_on_assignment policy runs it, so it needs the right to execute too.
  ['post', ASSIGN, [manage('policies'), EXECUTE]],
  ['delete', `${ASSIGN}/:assignment_id`, [manage('policies')]],
  ['post', '/policies/:policy_id/execute', [EXECUTE]],
  ['get', '/executions', ['view.policy_executions.enable']],
];

let held;
before(() => {
  for (const m of ['log', 'warn', 'error']) mock.method(console, m, () => {});
  mock.method(pg.Pool.prototype, 'query', async (text, params) => {
    if (/FROM employees e/.test(text)) return { rows: params[0] === 'staff' ? [{ role: 'technician' }] : [] };
    if (/SELECT role FROM users/.test(text)) return { rows: [{ role: 'client' }] };
    return { rows: [] };
  });
  mock.method(permissionService, 'checkPermission', async (id, key) => held.has(key));
  mock.method(permissionService, 'getUserRoles', async () => []);
  mock.method(permissionService, 'logPermissionAttempt', async () => {});
});
after(() => mock.restoreAll());
beforeEach(() => { held = new Set(); });

/** Runs the guards after authentication and reports whether the handler would be reached. */
async function guard(method, path, userId) {
  const layer = router.stack.find((l) => l.route?.path === path && l.route.methods[method]);
  const guards = layer.route.stack.slice(1, -1);
  const out = { status: 200, reached: false };
  const res = { status(c) { out.status = c; return this; }, json() { return this; } };
  const req = {
    user: { id: userId, role: userId === 'staff' ? 'technician' : 'client' },
    session: { userId }, params: {}, method, path, headers: {},
  };
  for (const { handle } of guards) {
    let next = false;
    await handle(req, res, () => { next = true; });
    if (!next) return out;
  }
  out.reached = true;
  return out;
}

test('every route in the router is listed here', () => {
  const actual = router.stack.filter((l) => l.route)
    .map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`).sort();
  assert.deepEqual(actual, ROUTES.map(([m, p]) => `${m} ${p}`).sort());
});

test('client users are refused on every route, reads included', async () => {
  held = new Set(ROUTES.flatMap(([, , keys]) => keys)); // even if a key check were fooled
  for (const [method, path] of ROUTES) {
    const out = await guard(method, path, 'client-user');
    assert.deepEqual(out, { status: 403, reached: false }, `${method} ${path}`);
  }
});

test('staff are refused without each required permission, and allowed with them', async () => {
  for (const [method, path, keys] of ROUTES) {
    for (const missing of keys) {
      held = new Set(keys.filter((k) => k !== missing));
      assert.equal((await guard(method, path, 'staff')).status, 403, `${method} ${path} without ${missing}`);
    }
    held = new Set(keys);
    assert.equal((await guard(method, path, 'staff')).reached, true, `${method} ${path}`);
  }
});
