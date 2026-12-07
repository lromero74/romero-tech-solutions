import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

// Real handlers against the scratch DB inside BEGIN/ROLLBACK (pool.query and
// pool.connect are redirected to one client; nested BEGIN/COMMIT are swallowed).
const { getPool } = await import('../config/database.js');
const { default: devicesRouter, updateRulesHandler } = await import('./agents/devices.js');
const { default: commandsRouter } = await import('./agents/commands.js');
const { default: registrationRouter } = await import('./agents/registration.js');
const { permissionService } = await import('../services/permissionService.js');
const { websocketService: ws } = await import('../services/websocketService.js');

const cfg = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 5499),
  user: process.env.TEST_DB_USER || 'rtsdev',
  database: process.env.TEST_DB_NAME || 'rtsdev',
  password: process.env.TEST_DB_PASSWORD
};
const last = (router, path, method) => {
  const l = router.stack.find((x) => x.route?.path === path && x.route.methods[method]);
  return l.route.stack[l.route.stack.length - 1].handle;
};
const stack = (router, path, method) =>
  router.stack.find((x) => x.route?.path === path && x.route.methods[method]).route.stack.map((s) => s.handle);
const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const quiet = async (fn) => { const o = [console.log, console.error, console.warn]; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { [console.log, console.error, console.warn] = o; } };

async function withDb(t, fn) {
  const client = new pg.Client(cfg);
  try { await client.connect(); } catch { t.skip('scratch DB unavailable'); return; }
  const pool = await getPool();
  const origQuery = pool.query;
  const origConnect = pool.connect;
  const origBroadcast = ws.broadcastAgentStatusUpdate;
  try {
    await client.query('BEGIN');
    pool.query = (text, params) => client.query(text, params);
    pool.connect = async () => ({
      query: (text, params) => (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i.test(text) ? Promise.resolve({}) : client.query(text, params)),
      release() {}
    });
    ws.broadcastAgentStatusUpdate = () => {};
    const emp = (await client.query(`INSERT INTO employees (email) VALUES ('rules-test@t.invalid') RETURNING id`)).rows[0].id;
    await client.query(
      `INSERT INTO employee_roles (employee_id, role_id) SELECT $1, id FROM roles WHERE name='manager'`, [emp]);
    const dev = (await client.query(
      `INSERT INTO agent_devices (agent_token, device_name, device_type, os_type, agent_version)
       VALUES ('tok-rules','rules-host','laptop','linux','1.0.0') RETURNING id`)).rows[0].id;
    await fn({ client, emp, dev });
  } finally {
    pool.query = origQuery;
    pool.connect = origConnect;
    ws.broadcastAgentStatusUpdate = origBroadcast;
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
    await pool.end().catch(() => {});
  }
}

test('migration 109: columns, defaults and permission grants exist', async (t) => {
  await withDb(t, async ({ client, dev }) => {
    const cols = (await client.query(
      `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
       WHERE table_name='agent_devices' AND column_name IN ('blocked_update_managers','update_block_hint','containers_detected')`)).rows;
    const by = Object.fromEntries(cols.map((c) => [c.column_name, c]));
    assert.equal(by.blocked_update_managers.data_type, 'ARRAY');
    assert.equal(by.blocked_update_managers.is_nullable, 'NO');
    assert.equal(by.update_block_hint.is_nullable, 'YES');
    assert.equal(by.containers_detected.data_type, 'boolean');
    const row = (await client.query('SELECT blocked_update_managers, update_block_hint, containers_detected FROM agent_devices WHERE id=$1', [dev])).rows[0];
    assert.deepEqual(row, { blocked_update_managers: [], update_block_hint: null, containers_detected: null });
    const grants = (await client.query(
      `SELECT r.name FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id
       WHERE p.permission_key='modify.device_update_rules.enable' AND rp.is_granted ORDER BY r.name`)).rows.map((r) => r.name);
    assert.deepEqual(grants, ['executive', 'manager']);
  });
});

test('PUT route chain is authMiddleware, requireEmployee, requirePermission, handler', () => {
  const chain = stack(devicesRouter, '/:agent_id/update-rules', 'put');
  assert.equal(chain.length, 4);
  assert.equal(chain[3], updateRulesHandler);
});

test('PUT update-rules: permission denied, client blocked, then saved + audited', async (t) => {
  await withDb(t, async ({ client, emp, dev }) => {
    const chain = stack(devicesRouter, '/:agent_id/update-rules', 'put');
    const [, requireEmployeeMw, requirePermMw] = chain;
    const run = async (user, body, id = dev, perm) => {
      const res = mkRes();
      const req = { params: { agent_id: id }, body, user, session: { userId: user.id }, headers: {}, method: 'PUT', path: '/' };
      const orig = permissionService.checkPermission;
      permissionService.checkPermission = async () => perm;
      const origLog = permissionService.logPermissionAttempt;
      const origRoles = permissionService.getUserRoles;
      permissionService.logPermissionAttempt = async () => {};
      permissionService.getUserRoles = async () => [];
      try {
        let proceeded = false;
        await quiet(() => requireEmployeeMw(req, res, () => { proceeded = true; }));
        if (!proceeded) return { res, reached: false };
        proceeded = false;
        await quiet(() => requirePermMw(req, res, () => { proceeded = true; }));
        if (!proceeded) return { res, reached: false };
        await quiet(() => updateRulesHandler(req, res));
        return { res, reached: true };
      } finally {
        permissionService.checkPermission = orig;
        permissionService.logPermissionAttempt = origLog;
        permissionService.getUserRoles = origRoles;
      }
    };
    const stored = async () => (await client.query('SELECT blocked_update_managers, update_block_hint FROM agent_devices WHERE id=$1', [dev])).rows[0];
    const good = { blocked_update_managers: ['dnf'], update_block_hint: 'Use the host procedure' };

    // client user cannot call it
    const cbiz = (await client.query(`INSERT INTO businesses (business_name, is_individual, rate_category_id) VALUES ('CB', false, NULL) RETURNING id`)).rows[0].id;
    const cu = (await client.query(
      `INSERT INTO users (email, first_name, last_name, business_id, role) VALUES ('rules-client@t.invalid','C','U',$1,'client') RETURNING id`, [cbiz])).rows[0].id;
    let r = await run({ id: cu, role: 'client' }, good, dev, true);
    assert.equal(r.reached, false);
    assert.equal(r.res.statusCode, 403);
    assert.equal(r.res.body.code, 'INSUFFICIENT_PERMISSIONS');
    // employee without the permission
    r = await run({ id: emp, role: 'manager' }, good, dev, false);
    assert.equal(r.reached, false);
    assert.equal(r.res.statusCode, 403);
    assert.deepEqual(await stored(), { blocked_update_managers: [], update_block_hint: null });

    // 400 on invalid manager / bad id; nothing saved
    r = await run({ id: emp, role: 'manager' }, { blocked_update_managers: ["dnf'; DROP TABLE agent_devices;--"] }, dev, true);
    assert.equal(r.res.statusCode, 400);
    assert.equal(r.res.body.code, 'INVALID_UPDATE_RULES');
    r = await run({ id: emp, role: 'manager' }, good, 'not-a-uuid', true);
    assert.equal(r.res.statusCode, 400);
    assert.deepEqual(await stored(), { blocked_update_managers: [], update_block_hint: null });

    // 404 for unknown device
    r = await run({ id: emp, role: 'manager' }, good, '00000000-0000-4000-8000-000000000000', true);
    assert.equal(r.res.statusCode, 404);

    // success: saved (sanitized), response = saved rules, audit row with before/after
    r = await run({ id: emp, role: 'manager' }, { blocked_update_managers: ['dnf', 'dnf'], update_block_hint: ' Use\nthe host procedure ' }, dev, true);
    assert.equal(r.res.statusCode, 200);
    assert.deepEqual(r.res.body, { success: true, data: { blockedUpdateManagers: ['dnf'], updateBlockHint: 'Use the host procedure' } });
    assert.deepEqual(await stored(), { blocked_update_managers: ['dnf'], update_block_hint: 'Use the host procedure' });
    const audit = (await client.query(
      `SELECT action_type, actor_employee_id, agent_device_id, payload FROM agent_action_audit WHERE agent_device_id=$1`, [dev])).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action_type, 'device.update_rules.modify');
    assert.equal(audit[0].actor_employee_id, emp);
    assert.equal(audit[0].payload.device_name, 'rules-host');
    assert.deepEqual(audit[0].payload.before, { blocked_update_managers: [], update_block_hint: null });
    assert.deepEqual(audit[0].payload.after, { blocked_update_managers: ['dnf'], update_block_hint: 'Use the host procedure' });
  });
});

test('enforcement on update_packages creation: blocked -> 409 exact code, not blocked -> queued', async (t) => {
  await withDb(t, async ({ client, emp, dev }) => {
    const post = last(commandsRouter, '/:agent_id/commands', 'post');
    const send = async (command_type, command_params) => {
      const res = mkRes();
      await quiet(() => post({ params: { agent_id: dev }, body: { command_type, command_params }, user: { id: emp, role: 'admin' } }, res));
      return res;
    };
    const queued = async () => (await client.query(`SELECT count(*)::int AS n FROM agent_commands WHERE agent_device_id=$1`, [dev])).rows[0].n;
    await client.query(`UPDATE agent_devices SET blocked_update_managers='{dnf}', update_block_hint='Run the maintenance job' WHERE id=$1`, [dev]);

    for (const scope of ['all', 'selected', 'security_only']) {
      const res = await send('update_packages', { manager: 'dnf', scope, packages: scope === 'selected' ? ['curl'] : [] });
      assert.equal(res.statusCode, 409, scope);
      assert.equal(res.body.success, false);
      assert.equal(res.body.code, 'UPDATE_MANAGER_BLOCKED');
      assert.equal(res.body.message, "Updates through 'dnf' are blocked on this device by an admin rule. Run the maintenance job");
    }
    assert.equal(await queued(), 0);

    // other managers and other command types unchanged
    assert.equal((await send('update_packages', { manager: 'apt', scope: 'all', packages: [] })).statusCode, 200);
    assert.equal((await send('run_diagnostics', { manager: 'dnf' })).statusCode, 200);
    assert.equal(await queued(), 2);

    // unblocked dnf works again
    await client.query(`UPDATE agent_devices SET blocked_update_managers='{}' WHERE id=$1`, [dev]);
    assert.equal((await send('update_packages', { manager: 'dnf', scope: 'all', packages: [] })).statusCode, 200);
  });
});

test('device list/detail: employees get rule fields, clients get none', async (t) => {
  await withDb(t, async ({ client, emp, dev }) => {
    await client.query(`UPDATE agent_devices SET blocked_update_managers='{dnf}', update_block_hint='h', containers_detected=true WHERE id=$1`, [dev]);
    const detail = last(devicesRouter, '/:agent_id', 'get');
    const list = last(devicesRouter, '/', 'get');
    const biz = (await client.query(`INSERT INTO businesses (business_name, is_individual, rate_category_id) VALUES ('B', false, NULL) RETURNING id`)).rows[0].id;
    await client.query('UPDATE agent_devices SET business_id=$2 WHERE id=$1', [dev, biz]);

    let res = mkRes();
    await quiet(() => detail({ params: { agent_id: dev }, user: { id: emp, role: 'admin' } }, res));
    assert.deepEqual([res.body.data.blockedUpdateManagers, res.body.data.updateBlockHint, res.body.data.containersDetected], [['dnf'], 'h', true]);
    assert.equal('blocked_update_managers' in res.body.data, false);

    res = mkRes();
    await quiet(() => detail({ params: { agent_id: dev }, user: { id: emp, role: 'client', business_id: biz } }, res));
    assert.equal(res.statusCode, 200);
    for (const k of ['blockedUpdateManagers', 'updateBlockHint', 'containersDetected', 'blocked_update_managers', 'update_block_hint', 'containers_detected']) {
      assert.equal(k in res.body.data, false, k);
    }

    res = mkRes();
    await quiet(() => list({ query: {}, user: { id: emp, role: 'admin' } }, res));
    const emp1 = res.body.data.agents.find((a) => a.id === dev);
    assert.deepEqual(emp1.blockedUpdateManagers, ['dnf']);
    res = mkRes();
    await quiet(() => list({ query: {}, user: { id: emp, role: 'client', business_id: biz } }, res));
    const cl = res.body.data.agents.find((a) => a.id === dev);
    assert.ok(cl);
    assert.equal('blockedUpdateManagers' in cl || 'blocked_update_managers' in cl || 'containersDetected' in cl, false);
  });
});

test('heartbeat containers_detected: strict boolean, COALESCE, broadcast', async (t) => {
  await withDb(t, async ({ client, dev }) => {
    const hb = last(registrationRouter, '/:agent_id/heartbeat', 'post');
    const broadcasts = [];
    ws.broadcastAgentStatusUpdate = (p) => { broadcasts.push(p); };
    const beat = async (body) => { const res = mkRes(); await quiet(() => hb({ params: { agent_id: dev }, body }, res)); };
    const val = async () => (await client.query('SELECT containers_detected FROM agent_devices WHERE id=$1', [dev])).rows[0].containers_detected;
    await beat({ status: 'online' });
    assert.equal(await val(), null);
    await beat({ containers_detected: 'true' });
    assert.equal(await val(), null);
    await beat({ containers_detected: 1 });
    assert.equal(await val(), null);
    await beat({ containers_detected: true });
    assert.equal(await val(), true);
    assert.equal(broadcasts.at(-1).containersDetected, true);
    await beat({ status: 'online' });
    assert.equal(await val(), true);
    await beat({ containers_detected: false });
    assert.equal(await val(), false);
  });
});
