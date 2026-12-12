/**
 * Database-backed tests. They create and drop their own database on a THROWAWAY Postgres:
 *   MW_TEST_PG_PORT=<port> [MW_TEST_PG_USER=t] node --test routes/agents/maintenanceWindow.test.js
 * Skipped when MW_TEST_PG_PORT is not set.
 */
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const PORT = process.env.MW_TEST_PG_PORT;
const DB = `mw_test_${process.pid}`;
const USER = process.env.MW_TEST_PG_USER || 't';
const skip = PORT ? false : 'set MW_TEST_PG_PORT to a throwaway Postgres';
Object.assign(process.env, {
  DB_HOST: '127.0.0.1', DB_PORT: PORT || '1', DB_USER: USER, DB_PASSWORD: 'x', DB_NAME: DB,
  DB_SSL: 'false', USE_SECRETS_MANAGER: 'false',
});

const E = (n) => `00000000-0000-0000-0000-0000000000${n}`;
const EXEC = E('e1'), MANAGER = E('e2'), MANAGER2 = E('e3'), TECH = E('e4');
const DEVICE = E('d1'), PLAIN = E('d2');

let db, router, service, window_;

const admin = async (sql) => {
  const c = new pg.Client({ host: '127.0.0.1', port: Number(PORT), user: USER, database: 'postgres' });
  await c.connect();
  await c.query(sql);
  await c.end();
};

const SCHEMA = `
  CREATE TABLE employees (id uuid PRIMARY KEY, is_active boolean DEFAULT true, first_name text, last_name text);
  CREATE TABLE roles (id serial PRIMARY KEY, name text, display_name text, is_active boolean DEFAULT true, sort_order int DEFAULT 0);
  CREATE TABLE employee_roles (employee_id uuid, role_id int);
  CREATE TABLE permissions (id serial PRIMARY KEY, permission_key text UNIQUE, resource_type text, action_type text, description text, is_active boolean);
  CREATE TABLE role_permissions (role_id int, permission_id int, is_granted boolean, UNIQUE (role_id, permission_id));
  CREATE TABLE permission_audit_log (employee_id uuid, permission_key text, result text, role_used text, action_details jsonb, resource_type text, resource_id text, ip_address text, user_agent text, created_at timestamptz DEFAULT now());
  CREATE TABLE agent_devices (id uuid PRIMARY KEY, business_id uuid, soft_delete boolean DEFAULT false,
    is_active boolean DEFAULT true, device_name text, device_type text, os_type text, os_version text, status text,
    last_heartbeat timestamptz, monitoring_enabled boolean, agent_version text, remote_control_enabled boolean,
    display_server text, xauth_status text, compositor text, rdp_listening boolean, tailscale_up boolean, tailscale_ip text,
    tailscale_name text, blocked_update_managers text[] DEFAULT '{}', update_block_hint text, containers_detected boolean,
    created_at timestamptz DEFAULT now(), updated_at timestamptz, created_by uuid, service_location_id uuid, trial_user_id uuid);
  CREATE TABLE businesses (id uuid PRIMARY KEY, business_name text, is_individual boolean);
  CREATE TABLE users (id uuid PRIMARY KEY, business_id uuid, email text, first_name text, last_name text, role text,
    is_primary_contact boolean, is_active boolean, soft_delete boolean, created_at timestamptz, subscription_tier text, devices_allowed int);
  CREATE TABLE service_locations (id uuid PRIMARY KEY, location_name text, street_address_1 text, street_address_2 text,
    city text, state text, zip_code text, country text);
  CREATE TABLE agent_metrics (agent_device_id uuid, collected_at timestamptz, patches_available int, security_patches_available int,
    patches_require_reboot boolean, package_managers_outdated int, homebrew_outdated int, npm_outdated int, pip_outdated int,
    mas_outdated int, distro_upgrade jsonb);
  CREATE TABLE agent_commands (id uuid PRIMARY KEY, agent_device_id uuid, command_type text, command_params jsonb, status text,
    requested_by uuid, approval_required boolean DEFAULT false, approved_by uuid, exit_code int, stdout text, stderr text,
    error_message text, created_at timestamptz DEFAULT now(), sent_at timestamptz, delivered_at timestamptz,
    started_at timestamptz, completed_at timestamptz);
  CREATE TABLE agent_action_audit (id serial PRIMARY KEY, prev_hash text, row_hash text, action_type text, actor_employee_id uuid,
    actor_business_id uuid, agent_device_id uuid, payload jsonb, source_ip text, user_agent text, occurred_at timestamptz);
  INSERT INTO roles (name, display_name) VALUES ('executive','Executive'), ('manager','Manager'), ('technician','Technician');
  INSERT INTO employees (id) VALUES ('${EXEC}'), ('${MANAGER}'), ('${MANAGER2}'), ('${TECH}');
  INSERT INTO employee_roles VALUES ('${EXEC}', 1), ('${MANAGER}', 2), ('${MANAGER2}', 2), ('${TECH}', 3);
`;

before(async () => {
  if (skip) return;
  mock.method(console, 'log', () => {});
  await admin(`CREATE DATABASE ${DB}`);
  db = new pg.Client({ host: '127.0.0.1', port: Number(PORT), user: USER, database: DB });
  await db.connect();
  await db.query(SCHEMA);
  const migration = readFileSync(new URL('../../migrations/110_host_maintenance_window.sql', import.meta.url), 'utf8');
  await db.query(migration);
  await db.query(migration); // idempotent
  router = (await import('./commands.js')).default;
  service = await import('../../services/hostMaintenanceService.js');
  window_ = await import('../../utils/maintenanceWindow.js');
});

after(async () => {
  if (skip) return;
  const { closePool } = await import('../../config/database.js');
  await closePool?.();
  await db.end();
  await admin(`DROP DATABASE ${DB} WITH (FORCE)`);
});

beforeEach(async () => {
  if (skip) return;
  await db.query('TRUNCATE agent_commands, agent_devices, agent_action_audit');
  await db.query(
    `INSERT INTO agent_devices (id, business_id, maintenance_window_available, maintenance_window_dry_run, maintenance_window_requires_approval)
     VALUES ($1, $3, true, true, false), ($2, $3, NULL, NULL, NULL)`,
    [DEVICE, PLAIN, E('b1')]
  );
});

/** Runs a route's handlers, skipping the first (authentication) middleware. */
async function call(method, path, { params = {}, body = {}, user = { id: EXEC, role: 'executive' } } = {}) {
  const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  assert.ok(layer, `route ${method} ${path} is missing`);
  const out = { status: 200, body: null };
  const res = {
    status(c) { out.status = c; return this; },
    json(b) { out.body = b; return this; },
  };
  const req = { params: { agent_id: DEVICE, ...params }, body, query: {}, user, session: { userId: user.id } };
  for (const { handle } of layer.route.stack.slice(1)) {
    let advanced = false;
    await handle(req, res, () => { advanced = true; });
    if (!advanced) break;
  }
  return out;
}

const request = (opts = {}, dryRun = false, extra = {}) => call('post', '/:agent_id/commands', {
  body: { command_type: 'run_maintenance_window', command_params: { dry_run: dryRun }, ...extra }, ...opts,
});
const rows = async () => (await db.query('SELECT * FROM agent_commands ORDER BY created_at')).rows;
const setApproval = () => db.query('UPDATE agent_devices SET maintenance_window_requires_approval = true WHERE id = $1', [DEVICE]);
/** The agent's poll: last handler only (agent-token middlewares skipped). */
const pickup = async () => {
  const layer = router.stack.find((l) => l.route && l.route.path === '/:agent_id/commands' && l.route.methods.get);
  let body = null;
  const res = { status() { return this; }, json(b) { body = b; return this; } };
  await layer.route.stack.at(-1).handle({ params: { agent_id: DEVICE } }, res);
  return body.data.commands;
};
const decide = (verb, commandId, id = MANAGER, body = {}) => call('post', `/:agent_id/commands/:command_id/${verb}`, {
  params: { command_id: commandId }, user: { id, role: 'manager' }, body,
});
const insert = (values) => {
  const row = { id: E('c1'), agent_device_id: DEVICE, command_type: 'run_maintenance_window', status: 'pending', requested_by: EXEC, ...values };
  const keys = Object.keys(row);
  return db.query(`INSERT INTO agent_commands (${keys}) VALUES (${keys.map((_, i) => `$${i + 1}`)})`, Object.values(row));
};
const ago = (minutes) => new Date(Date.now() - minutes * 60000);

test('request: queues exactly {dry_run}, auto-approved, and audited', { skip }, async () => {
  const res = await request();
  assert.equal(res.status, 200);
  const [row] = await rows();
  assert.deepEqual(row.command_params, { dry_run: false });
  assert.equal(row.approved_by, EXEC);
  assert.equal(row.approval_required, false);
  const audit = await db.query('SELECT action_type, payload FROM agent_action_audit');
  assert.equal(audit.rows[0].action_type, 'maintenance_window.request');
  assert.equal(audit.rows[0].payload.command_id, res.body.data.command_id);
});

test('request: clients are refused, even for their own device', { skip }, async () => {
  const res = await request({ user: { id: E('f1'), role: 'client', business_id: E('b1') } });
  assert.equal(res.status, 403);
  assert.equal((await rows()).length, 0);
});

test('request: needs the permission (technician refused, manager allowed)', { skip }, async () => {
  assert.equal((await request({ user: { id: TECH, role: 'technician' } })).status, 403);
  assert.equal((await rows()).length, 0);
  assert.equal((await request({ user: { id: MANAGER, role: 'manager' } })).status, 200);
});

test('request: anything but exactly {dry_run: boolean} is a 400', { skip }, async () => {
  for (const command_params of [{}, { dry_run: 'false' }, { dry_run: false, command: 'rm -rf /' }, [], null]) {
    const res = await request({ body: { command_type: 'run_maintenance_window', command_params } });
    assert.equal(res.status, 400, JSON.stringify(command_params));
  }
  assert.equal((await rows()).length, 0);
});

test('request: 409 when the device offers no window, or no preview', { skip }, async () => {
  const none = await request({ params: { agent_id: PLAIN } });
  assert.equal(none.body.code, 'MAINTENANCE_WINDOW_UNAVAILABLE');
  await db.query('UPDATE agent_devices SET maintenance_window_dry_run = false');
  assert.equal((await request({}, true)).body.code, 'MAINTENANCE_WINDOW_NO_DRY_RUN');
  assert.equal((await rows()).length, 0);
});

test('request: one open run per device, even when two arrive at once', { skip }, async () => {
  const results = await Promise.all([request(), request()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(results.find((r) => r.status === 409).body.code, 'MAINTENANCE_WINDOW_BUSY');
  assert.equal((await rows()).length, 1);
});

test('approval is forced by the host, whatever the body says, and blocks pickup', { skip }, async () => {
  await setApproval();
  assert.equal((await request({}, false, { requires_approval: false })).status, 200);
  const [row] = await rows();
  assert.equal(row.approval_required, true);
  assert.equal(row.approved_by, null);
  assert.deepEqual(await pickup(), []);
  assert.equal((await rows())[0].status, 'pending');
});

test('pickup filter holds for other command types too', { skip }, async () => {
  await insert({ command_type: 'reboot_host', approval_required: true });
  await insert({ id: E('c2'), command_type: 'run_diagnostics', approval_required: false });
  assert.deepEqual((await pickup()).map((c) => c.command_type), ['run_diagnostics']);
});

test('approve: a second person releases the run to the agent, audited', { skip }, async () => {
  await setApproval();
  const id = (await request()).body.data.command_id;
  assert.equal((await decide('approve', id)).status, 200);
  const [row] = await rows();
  assert.equal(row.approved_by, MANAGER);
  assert.ok(row.approved_at);
  assert.equal((await pickup()).length, 1);
  const audit = await db.query("SELECT 1 FROM agent_action_audit WHERE action_type = 'agent_command.approve'");
  assert.equal(audit.rows.length, 1);
  assert.equal((await decide('approve', id, MANAGER2)).body.code, 'NOT_AWAITING_APPROVAL');
});

test('approve: never your own, never without permission, never a client', { skip }, async () => {
  await setApproval();
  const id = (await request({ user: { id: MANAGER, role: 'manager' } })).body.data.command_id;
  assert.equal((await decide('approve', id, MANAGER)).body.code, 'SELF_APPROVAL');
  assert.equal((await decide('reject', id, MANAGER)).body.code, 'SELF_APPROVAL');
  assert.equal((await decide('approve', id, TECH)).status, 403);
  const client = await call('post', '/:agent_id/commands/:command_id/approve', {
    params: { command_id: id }, user: { id: E('f1'), role: 'client' },
  });
  assert.equal(client.status, 403);
  assert.equal((await rows())[0].approved_by, null);
});

test('approve: bad ids are a 400, another device is a 404', { skip }, async () => {
  assert.equal((await decide('approve', "x'; DROP TABLE agent_commands;--")).status, 400);
  await insert({ approval_required: true });
  const res = await call('post', '/:agent_id/commands/:command_id/approve', {
    params: { agent_id: PLAIN, command_id: E('c1') }, user: { id: MANAGER, role: 'manager' },
  });
  assert.equal(res.status, 404);
});

test('reject: cancels with the reason and frees the device', { skip }, async () => {
  await setApproval();
  const id = (await request()).body.data.command_id;
  assert.equal((await decide('reject', id, MANAGER, { reason: 'not\nnow' })).status, 200);
  const [row] = await rows();
  assert.equal(row.status, 'cancelled');
  assert.equal(row.error_message, 'rejected: not now');
  assert.equal((await request()).status, 200);
});

test('expiry: stale rows close so Run never stays blocked', { skip }, async () => {
  const cases = [
    ['unapproved for over 24h', { approval_required: true, created_at: ago(25 * 60) }, 'cancelled'],
    ['approved but never picked up', { approved_by: EXEC, created_at: ago(31) }, 'cancelled'],
    ['delivered, no result', { status: 'delivered', delivered_at: ago(511), created_at: ago(600) }, 'failed'],
    ['executing, no result', { status: 'executing', started_at: ago(511), created_at: ago(600) }, 'failed'],
    ['still running', { status: 'executing', started_at: ago(400), created_at: ago(401) }, 'executing'],
    ['still waiting for approval', { approval_required: true, created_at: ago(23 * 60) }, 'pending'],
  ];
  for (const [name, values, expected] of cases) {
    await db.query('TRUNCATE agent_commands');
    await insert(values);
    await service.expireStaleCommands(DEVICE);
    assert.equal((await rows())[0].status, expected, name);
  }
});

test('expiry: other command types only expire while unapproved', { skip }, async () => {
  await insert({ command_type: 'reboot_host', approved_by: EXEC, created_at: ago(600) });
  await service.expireStaleCommands(DEVICE);
  assert.equal((await rows())[0].status, 'pending');
});

test('command list: clients never see maintenance runs or their output', { skip }, async () => {
  await insert({ status: 'completed', stdout: '{"log_tail":"secret"}' });
  await insert({ id: E('c2'), command_type: 'reboot_host', status: 'completed' });
  const client = await call('get', '/:agent_id/commands/list', { user: { id: E('f1'), role: 'client', business_id: E('b1') } });
  assert.deepEqual(client.body.data.commands.map((c) => c.command_type), ['reboot_host']);
  assert.equal(client.body.data.count, 1);
  assert.ok(!JSON.stringify(client.body).includes('secret'));
  const staff = await call('get', '/:agent_id/commands/list');
  assert.equal(staff.body.data.count, 2);
});

test('payload: staff get camelCase facts and the approver count, clients get nothing', { skip }, async () => {
  await setApproval();
  const read = async () => (await db.query('SELECT * FROM agent_devices WHERE id = $1', [DEVICE])).rows;
  const [staff] = await service.withMaintenancePayload(await read(), true);
  assert.equal(staff.maintenanceWindowAvailable, true);
  assert.equal(staff.maintenanceWindowEligibleApprovers, 3); // executive + two managers
  assert.ok(!('maintenance_window_available' in staff));
  const [client] = await service.withMaintenancePayload(await read(), false);
  assert.ok(!Object.keys(client).some((k) => /maintenance/i.test(k)));
});

test('heartbeat facts: only real booleans are accepted', { skip }, () => {
  assert.deepEqual(
    window_.sanitizeMaintenanceFacts({ maintenance_window_available: 'true', maintenance_window_dry_run: false }),
    { available: null, dryRun: false, requiresApproval: null }
  );
});

test('heartbeat stores the host facts, ignores non-booleans and keeps them when an old agent sends none', { skip }, async () => {
  const registration = (await import('./registration.js')).default;
  const layer = registration.stack.find((l) => l.route && l.route.path === '/:agent_id/heartbeat');
  const beat = async (body) => {
    const out = { status: 200 };
    await layer.route.stack.at(-1).handle(
      { params: { agent_id: PLAIN }, body },
      { status(c) { out.status = c; return this; }, json() { return this; } }
    );
    assert.equal(out.status, 200);
    return (await db.query(
      `SELECT maintenance_window_available AS a, maintenance_window_dry_run AS d, maintenance_window_requires_approval AS r
         FROM agent_devices WHERE id = $1`, [PLAIN])).rows[0];
  };
  assert.deepEqual(await beat({ maintenance_window_available: true, maintenance_window_dry_run: false, maintenance_window_requires_approval: true }), { a: true, d: false, r: true });
  assert.deepEqual(await beat({}), { a: true, d: false, r: true });
  assert.deepEqual(await beat({ maintenance_window_available: 'false' }), { a: true, d: false, r: true });
  assert.deepEqual(await beat({ maintenance_window_available: false }), { a: false, d: false, r: true });
});

test('device list and detail: staff see the window facts, clients do not', { skip }, async () => {
  await setApproval();
  const devices = (await import('./devices.js')).default;
  const read = async (path, user) => {
    const layer = devices.stack.find((l) => l.route && l.route.path === path && l.route.methods.get);
    const out = { status: 200, body: null };
    await layer.route.stack.at(-1).handle(
      { params: { agent_id: DEVICE }, query: {}, user },
      { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } }
    );
    assert.equal(out.status, 200);
    return path === '/' ? out.body.data.agents.find((a) => a.id === DEVICE) : out.body.data;
  };
  for (const path of ['/', '/:agent_id']) {
    const staff = await read(path, { id: EXEC, role: 'executive' });
    assert.equal(staff.maintenanceWindowAvailable, true, path);
    assert.equal(staff.maintenanceWindowEligibleApprovers, 3, path);
    const client = await read(path, { id: E('f1'), role: 'client', business_id: E('b1') });
    assert.ok(!Object.keys(client).some((k) => /maintenance/i.test(k)), path);
  }
});

test('pickup cannot resurrect a run that is being rejected at the same moment', { skip }, async () => {
  await insert({ approved_by: MANAGER });
  const other = new pg.Client({ host: '127.0.0.1', port: Number(PORT), user: USER, database: DB });
  await other.connect();
  try {
    await other.query('BEGIN');
    await other.query("UPDATE agent_commands SET status = 'cancelled' WHERE id = $1", [E('c1')]);
    const polling = pickup();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await other.query('COMMIT');
    assert.deepEqual(await polling, []);
    assert.equal((await rows())[0].status, 'cancelled');
  } finally {
    await other.end();
  }
});

test('pickup never delivers an over-age run, even when expiry itself fails', { skip }, async () => {
  await insert({ approved_by: EXEC, created_at: ago(31) });
  await db.query(`
    CREATE FUNCTION no_cancel() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'expiry broken'; END $$;
    CREATE TRIGGER no_cancel BEFORE UPDATE ON agent_commands FOR EACH ROW
      WHEN (NEW.status = 'cancelled') EXECUTE FUNCTION no_cancel();`);
  const warn = mock.method(console, 'warn', () => {});
  const error = mock.method(console, 'error', () => {});
  try {
    assert.deepEqual(await pickup(), []);
    assert.equal((await rows())[0].status, 'pending');
  } finally {
    warn.mock.restore();
    error.mock.restore();
    await db.query('DROP TRIGGER no_cancel ON agent_commands; DROP FUNCTION no_cancel();');
  }
});

test('pickup delivers oldest first and marks exactly what it returns', { skip }, async () => {
  await insert({ command_type: 'reboot_host', created_at: ago(5) });
  await insert({ id: E('c2'), command_type: 'run_diagnostics', created_at: ago(10) });
  assert.deepEqual((await pickup()).map((c) => c.command_type), ['run_diagnostics', 'reboot_host']);
  assert.ok((await rows()).every((r) => r.status === 'delivered' && r.delivered_at));
  assert.deepEqual(await pickup(), []);
});

test('combined route: the allow-list leaves maintenance runs and their approval intact', { skip }, async () => {
  await setApproval();
  const client = await request({ user: { id: E('f1'), role: 'client', userType: 'client', business_id: E('b1') } });
  assert.equal(client.status, 403);
  assert.equal(client.body.code, 'PERMISSION_DENIED');
  const staff = await request({ user: { id: EXEC, role: 'executive', userType: 'employee' } });
  assert.equal(staff.status, 200);
  assert.equal((await decide('approve', staff.body.data.command_id)).status, 200);
  assert.equal((await pickup()).length, 1);
});

test('migration 111: executive, manager and technician can send commands; others cannot', { skip }, async () => {
  const sql = readFileSync(new URL('../../migrations/111_send_agent_commands_grants.sql', import.meta.url), 'utf8');
  await db.query("INSERT INTO roles (name, display_name) VALUES ('sales', 'Sales')");
  await db.query(sql);
  await db.query(sql); // idempotent
  const { permissionService } = await import('../../services/permissionService.js');
  const can = async (id, role) => {
    await db.query('INSERT INTO employees (id) VALUES ($1)', [id]);
    await db.query('INSERT INTO employee_roles SELECT $1, id FROM roles WHERE name = $2', [id, role]);
    return permissionService.checkPermission(id, 'send.agent_commands.enable', { skipAuditLog: true });
  };
  assert.equal(await can(E('a1'), 'executive'), true);
  assert.equal(await can(E('a2'), 'manager'), true);
  assert.equal(await can(E('a3'), 'technician'), true);
  assert.equal(await can(E('a4'), 'sales'), false);
});

test('migration 112: technician gets the three automation view keys and nothing more', { skip }, async () => {
  const keys = ['view.automation_scripts', 'view.automation_policies', 'view.policy_executions',
    'manage.automation_scripts', 'manage.automation_policies', 'execute.automation_policies'].map((k) => `${k}.enable`);
  for (const key of keys) {
    await db.query('INSERT INTO permissions (permission_key, is_active) VALUES ($1, true) ON CONFLICT DO NOTHING', [key]);
  }
  const sql = readFileSync(new URL('../../migrations/112_automation_view_grants.sql', import.meta.url), 'utf8');
  await db.query(sql);
  await db.query(sql); // idempotent
  const granted = (await db.query(
    `SELECT r.name, p.permission_key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE rp.is_granted AND p.permission_key ~ 'automation|policy_execution' ORDER BY 2`)).rows;
  assert.deepEqual(granted, keys.slice(0, 3).sort().map((permission_key) => ({ name: 'technician', permission_key })));
});
