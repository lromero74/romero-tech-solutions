import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import router from './deployment.js';
import { permissionService } from '../services/permissionService.js';

const view = (r) => `view.${r}.enable`;
const manage = (r) => `manage.${r}.enable`;

/** Every route the router has, with the permission it must demand. */
const ROUTES = [
  ['get', '/packages', view('software_packages')],
  ['get', '/packages/:package_id', view('software_packages')],
  ['post', '/packages', manage('software_packages')],
  ['get', '/schedules', view('deployment_schedules')],
  ['get', '/schedules/:schedule_id', view('deployment_schedules')],
  ['post', '/schedules', manage('deployment_schedules')],
  ['get', '/deployments', view('deployments')],
  ['post', '/deployments', manage('deployments')],
  ['get', '/history', view('deployments')],
];

let held;
before(() => {
  for (const m of ['log', 'warn', 'error']) mock.method(console, m, () => {});
  mock.method(pg.Pool.prototype, 'query', async (text, params) => {
    if (/FROM employees e/.test(text)) return { rows: params[0] === 'staff' ? [{ role: 'manager' }] : [] };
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
  const out = { status: 200, reached: false };
  const res = { status(c) { out.status = c; return this; }, json() { return this; } };
  const req = {
    user: { id: userId, role: userId === 'staff' ? 'manager' : 'client' },
    session: { userId }, params: {}, method, path, headers: {},
  };
  for (const { handle } of layer.route.stack.slice(1, -1)) {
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
  held = new Set(ROUTES.map(([, , key]) => key));
  for (const [method, path] of ROUTES) {
    assert.deepEqual(await guard(method, path, 'client-user'), { status: 403, reached: false }, `${method} ${path}`);
  }
});

test('staff are refused without the permission, and allowed with it', async () => {
  for (const [method, path, key] of ROUTES) {
    held = new Set();
    assert.equal((await guard(method, path, 'staff')).status, 403, `${method} ${path} without ${key}`);
    held = new Set([key]);
    assert.equal((await guard(method, path, 'staff')).reached, true, `${method} ${path}`);
  }
});
