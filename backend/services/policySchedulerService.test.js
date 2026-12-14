/**
 * Database-backed tests for creating agent commands from policies and security actions. The
 * tables mirror the real ones (no requires_approval on agent_commands; history columns from
 * migration 043). Creates and drops its own database on a THROWAWAY Postgres:
 *   CMD_TEST_PG_PORT=<port> [CMD_TEST_PG_USER=t] node --test services/policySchedulerService.test.js
 */
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const PORT = process.env.CMD_TEST_PG_PORT;
const DB = `cmd_test_${process.pid}`;
const USER = process.env.CMD_TEST_PG_USER || 't';
const skip = PORT ? false : 'set CMD_TEST_PG_PORT to a throwaway Postgres';
Object.assign(process.env, {
  DB_HOST: '127.0.0.1', DB_PORT: PORT || '1', DB_USER: USER, DB_PASSWORD: 'x', DB_NAME: DB,
  DB_SSL: 'false', USE_SECRETS_MANAGER: 'false',
});

const E = (n) => `00000000-0000-0000-0000-0000000000${n}`;
const EMPLOYEE = E('e1'), CREATOR = E('e2'), DEVICE = E('d1'), POLICY = E('a1'), SCRIPT = E('a2');

let db, scheduler, securityRouter;

const admin = async (sql) => {
  const c = new pg.Client({ host: '127.0.0.1', port: Number(PORT), user: USER, database: 'postgres' });
  await c.connect();
  await c.query(sql);
  await c.end();
};

const SCHEMA = `
  CREATE TABLE agent_devices (id uuid PRIMARY KEY, device_name text, business_id uuid, os_type text, status text DEFAULT 'online',
    is_active boolean DEFAULT true, soft_delete boolean DEFAULT false);
  CREATE TABLE automation_scripts (id uuid PRIMARY KEY, supported_os text[]);
  CREATE TABLE automation_policies (id uuid PRIMARY KEY, script_id uuid);
  CREATE TABLE policy_assignments (id serial PRIMARY KEY, policy_id uuid, agent_device_id uuid, business_id uuid);
  CREATE TABLE agent_commands (id uuid PRIMARY KEY, agent_device_id uuid, command_type text, command_params jsonb, status text,
    requested_by uuid NOT NULL, approval_required boolean DEFAULT false, approved_by uuid, created_at timestamptz DEFAULT now());
  CREATE TABLE policy_execution_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), policy_id uuid NOT NULL, assignment_id uuid,
    agent_device_id uuid NOT NULL, execution_type varchar(50) DEFAULT 'scheduled', triggered_by_employee_id uuid,
    triggered_by_event varchar(100), script_id uuid, script_parameters jsonb, status varchar(50) NOT NULL,
    started_at timestamptz DEFAULT now(), completed_at timestamptz, runtime_seconds decimal(10,2), exit_code int,
    stdout text, stderr text, error_message text, compliance_check_passed boolean, compliance_violations jsonb, raw_output jsonb);
  CREATE TABLE agent_action_audit (id serial PRIMARY KEY, prev_hash text, row_hash text, action_type text, actor_employee_id uuid,
    actor_business_id uuid, agent_device_id uuid, payload jsonb, source_ip text, user_agent text, occurred_at timestamptz);
  INSERT INTO agent_devices (id, device_name, os_type) VALUES ('${DEVICE}', 'host', 'linux');
`;

before(async () => {
  if (skip) return;
  mock.method(console, 'log', () => {});
  await admin(`CREATE DATABASE ${DB}`);
  db = new pg.Client({ host: '127.0.0.1', port: Number(PORT), user: USER, database: DB });
  await db.connect();
  await db.query(SCHEMA);
  scheduler = (await import('./policySchedulerService.js')).policySchedulerService;
  securityRouter = (await import('../routes/securityActions.js')).default;
});

after(async () => {
  if (skip) return;
  const { closePool } = await import('../config/database.js');
  await closePool();
  await db.end();
  await admin(`DROP DATABASE ${DB} WITH (FORCE)`);
});

beforeEach(async () => {
  if (skip) return;
  await db.query('TRUNCATE agent_commands, policy_execution_history, agent_action_audit');
});

const policy = { id: POLICY, policy_name: 'p', script_id: SCRIPT, script_content: 'true', timeout_seconds: 60, created_by: CREATOR };
const one = async (table) => (await db.query(`SELECT * FROM ${table}`)).rows[0];
/** The condition the agent poll uses to decide a pending command may be delivered. */
const deliverable = async () => (await db.query(
  `SELECT 1 FROM agent_commands WHERE status = 'pending' AND (approval_required IS NOT TRUE OR approved_by IS NOT NULL)`
)).rows.length;

test('a manually triggered policy queues a deliverable command and records its history', { skip }, async () => {
  const commandId = await scheduler.createAgentCommand(DEVICE, policy, 'manual', EMPLOYEE);
  const command = await one('agent_commands');
  assert.equal(command.id, commandId);
  assert.equal(command.command_type, 'run_script');
  assert.equal(command.approval_required, false);
  assert.equal(command.approved_by, EMPLOYEE);
  assert.equal(await deliverable(), 1);
  const history = await one('policy_execution_history');
  assert.equal(history.execution_type, 'manual');
  assert.equal(history.status, 'running');
  assert.equal(history.triggered_by_employee_id, EMPLOYEE);
});

test('a scheduled run is attributed to the policy creator and is deliverable', { skip }, async () => {
  await scheduler.createAgentCommand(DEVICE, policy, 'scheduled', null);
  const command = await one('agent_commands');
  assert.equal(command.requested_by, CREATOR);
  assert.equal(command.approved_by, CREATOR);
  assert.equal(await deliverable(), 1);
  // Nobody pressed a button, so the history does not claim anyone did.
  assert.equal((await one('policy_execution_history')).triggered_by_employee_id, null);
});

test('a scheduled run with no one to attribute it to queues nothing and says why', { skip }, async () => {
  const error = mock.method(console, 'error', () => {});
  try {
    await assert.rejects(scheduler.createAgentCommand(DEVICE, { ...policy, created_by: null }, 'scheduled', null), /no creator/);
  } finally {
    error.mock.restore();
  }
  assert.equal(await one('agent_commands'), undefined);
});

test('the agent result closes the matching history row only', { skip }, async () => {
  const first = await scheduler.createAgentCommand(DEVICE, policy, 'scheduled', null);
  await scheduler.createAgentCommand(DEVICE, policy, 'scheduled', null);
  await scheduler.updateExecutionHistory(first, 'failed', { output: "it's broken" }, 'exit 1');
  const { rows } = await db.query('SELECT * FROM policy_execution_history ORDER BY status');
  assert.deepEqual(rows.map((r) => r.status), ['failed', 'running']);
  assert.equal(rows[0].error_message, 'exit 1');
  assert.ok(rows[0].completed_at);
  assert.equal(rows[0].raw_output.agent_command_id, first);
  assert.equal(rows[0].raw_output.result.output, "it's broken");
});

test('a security action queues a deliverable command', { skip }, async () => {
  const layer = securityRouter.stack.find((l) => l.route?.methods.post);
  const out = { status: 200, body: null };
  const req = {
    params: { agent_id: DEVICE, agentId: DEVICE }, body: { capability: 'firewall', action: 'enable' },
    user: { id: EMPLOYEE, role: 'executive' }, session: { userId: EMPLOYEE }, headers: {}, ip: '127.0.0.1',
  };
  await layer.route.stack.at(-1).handle(req, { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal((await one('agent_commands')).approval_required, false);
  assert.equal(await deliverable(), 1);
});

const BIZ = E('b1'), LIVE = E('d2'), DELETED = E('d3'), INACTIVE = E('d4');
const targets = async () => (await scheduler.getTargetAgents(POLICY)).map((r) => r.agent_id).sort();
const setup = async (assign, devices) => {
  await db.query('TRUNCATE policy_assignments, automation_policies, automation_scripts');
  await db.query('DELETE FROM agent_devices');
  await db.query('INSERT INTO automation_policies (id, script_id) VALUES ($1, NULL)', [POLICY]);
  for (const [id, active, deleted] of devices) {
    await db.query('INSERT INTO agent_devices (id, device_name, business_id, os_type, is_active, soft_delete) VALUES ($1, $6, $2, $3, $4, $5)',
      [id, BIZ, 'linux', active, deleted, `dev-${id.slice(-2)}`]);
  }
  await db.query('INSERT INTO policy_assignments (policy_id, agent_device_id, business_id) VALUES ($1, $2, $3)', [POLICY, assign.device ?? null, assign.business ?? null]);
};

for (const c of [
  { name: 'direct to a soft-deleted device', assign: { device: DELETED }, want: [] },
  { name: 'direct to an inactive device', assign: { device: INACTIVE }, want: [] },
  { name: 'direct to a live device', assign: { device: LIVE }, want: [LIVE] },
  { name: 'business-level skips deleted and inactive devices', assign: { business: BIZ }, want: [LIVE] },
]) {
  test(`target selection: ${c.name}`, { skip }, async () => {
    await setup(c.assign, [[LIVE, true, false], [DELETED, true, true], [INACTIVE, false, false]]);
    assert.deepEqual(await targets(), c.want);
  });
}
