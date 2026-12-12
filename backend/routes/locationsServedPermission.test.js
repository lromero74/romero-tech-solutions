import { test, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';
import router from './locations.js';
import { permissionService } from '../services/permissionService.js';

const KEY = 'modify.service_locations.enable';
// Real checkPermission; only the role and grant lookups are faked.
const ROLES = { sales: [{ name: 'sales' }], technician: [{ name: 'technician' }] };

before(() => {
  for (const m of ['log', 'warn', 'error']) mock.method(console, m, () => {});
  mock.method(permissionService, 'getUserRoles', async (id) => ROLES[id] || []);
  mock.method(permissionService, 'hasRole', async () => false);
  mock.method(permissionService, '_checkPermissionInDatabase', async (id, key) => id === 'sales' && key === KEY);
  mock.method(permissionService, 'logPermissionAttempt', async () => {});
});
after(() => mock.restoreAll());

async function guard(userId, role) {
  const layer = router.stack.find((l) => l.route?.path === '/served' && l.route.methods.post);
  const out = { status: 200, reached: false };
  const res = { status(c) { out.status = c; return this; }, json() { return this; } };
  const req = { user: { id: userId, role }, session: { userId }, params: {}, headers: {}, method: 'POST', path: '/served' };
  for (const { handle } of layer.route.stack.slice(1, -1)) {
    let next = false;
    await handle(req, res, () => { next = true; });
    if (!next) return out;
  }
  out.reached = true;
  return out;
}

test('a client user cannot replace the served areas', async () => {
  assert.deepEqual(await guard('client-user', 'client'), { status: 403, reached: false });
});

test('staff without the permission cannot either', async () => {
  assert.deepEqual(await guard('technician', 'technician'), { status: 403, reached: false });
});

test('a role holding the permission still can, sales included', async () => {
  assert.equal((await guard('sales', 'sales')).reached, true);
});
