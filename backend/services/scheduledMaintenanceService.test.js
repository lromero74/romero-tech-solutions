import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  scheduleRun, cancelRun, listRuns, tickDispatch, onCommandFinished,
  GRACE_MS, DEFAULT_WINDOW_MS, FAILED_CHECK_TYPE, MISSED_CHECK_TYPE,
} from './scheduledMaintenanceService.js';
import { alertEscalationService } from './alertEscalationService.js';
import { alertNotificationService } from './alertNotificationService.js';
import maintenanceScheduleRouter from '../routes/agents/maintenanceSchedule.js';
import { authMiddleware, requireEmployee } from '../middleware/authMiddleware.js';
import { permissionService } from './permissionService.js';

const DEV = '11111111-1111-4111-8111-111111111111';
const EMP = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-12T10:00:00Z');
const inMin = (m) => new Date(NOW.getTime() + m * 60000).toISOString();

let calls, state, deps, fired, windows, requestResult;

function makeDeps() {
  calls = [];
  fired = [];
  windows = { created: [], cancelled: [] };
  requestResult = { status: 200, body: { success: true, data: { command_id: 'cmd-1' } } };
  state = {
    device: { maintenance_window_available: true, maintenance_window_dry_run: true },
    clash: false, rows: [], command: null, alertSeen: false, cancelFound: true, openDevices: [],
  };
  return {
    now: () => NOW,
    query: async (text, params) => {
      calls.push({ text, params });
      if (/FROM agent_devices WHERE id = \$1 AND soft_delete/.test(text)) return { rows: state.device ? [state.device] : [] };
      if (/AND run_at > \$2 AND run_at < \$3/.test(text)) return { rows: state.clash ? [{ id: 'x' }] : [] };
      if (/INSERT INTO scheduled_maintenance_runs/.test(text)) {
        return { rows: [{ id: params[0], agent_device_id: params[1], run_at: params[2], dry_run: params[3], status: 'queued', created_by: params[4], suppression_window_id: params[5], reason: params[6] }] };
      }
      if (/SET status = 'cancelled'/.test(text)) return { rows: state.cancelFound ? [{ id: params[0], suppression_window_id: 'w1' }] : [] };
      if (/SELECT status FROM scheduled_maintenance_runs/.test(text)) return { rows: state.existing ? [{ status: 'dispatched' }] : [] };
      if (/SELECT DISTINCT agent_device_id FROM agent_commands/.test(text)) return { rows: state.openDevices.map((id) => ({ agent_device_id: id })) };
      if (/WHERE status = 'dispatched' AND command_id IS NULL AND dispatched_at/.test(text)) {
        return { rows: state.rows.filter((r) => r.status === 'dispatched' && !r.command_id && new Date(r.dispatched_at) < params[0]).map((r) => ({ id: r.id })) };
      }
      if (/SET status = 'failed', updated_at/.test(text)) {
        const r = state.rows.find((x) => x.id === params[0] && x.status === 'dispatched' && !x.command_id);
        if (!r) return { rows: [] };
        r.status = 'failed';
        return { rows: [{ ...r }] };
      }
      if (/SELECT id FROM scheduled_maintenance_runs\s+WHERE status = 'queued'/.test(text)) {
        return { rows: state.rows.filter((r) => r.status === 'queued' && new Date(r.run_at) <= params[0]).map((r) => ({ id: r.id })) };
      }
      if (/SET status = 'dispatched'/.test(text)) {
        const r = state.rows.find((x) => x.id === params[0] && x.status === 'queued');
        if (!r) return { rows: [] };
        r.status = 'dispatched';
        return { rows: [{ ...r }] };
      }
      if (/SET command_id/.test(text)) { state.rows.find((x) => x.id === params[0]).command_id = params[1]; return { rows: [] }; }
      if (/SET status = \$2, outcome_note = \$3, finished_at = \$4, updated_at = \$4\s+WHERE id = \$1/.test(text)) {
        const r = state.rows.find((x) => x.id === params[0]); r.status = params[1]; r.outcome_note = params[2]; return { rows: [] };
      }
      if (/FROM agent_commands WHERE id = \$1/.test(text)) return { rows: state.command ? [state.command] : [] };
      if (/WHERE command_id = \$1 AND status = 'dispatched'/.test(text)) {
        const r = state.rows.find((x) => x.command_id === params[0] && x.status === 'dispatched');
        if (!r) return { rows: [] };
        r.status = params[1]; r.outcome_note = params[2];
        return { rows: [{ id: r.id, dry_run: r.dry_run }] };
      }
      if (/SELECT id, dry_run FROM scheduled_maintenance_runs WHERE command_id/.test(text)) {
        const r = state.rows.find((x) => x.command_id === params[0]);
        return { rows: r ? [{ id: r.id, dry_run: r.dry_run }] : [] };
      }
      if (/FROM alert_history/.test(text)) return { rows: state.alertSeen ? [{ id: 1 }] : [] };
      if (/SELECT business_id, device_name FROM agent_devices/.test(text)) return { rows: [{ business_id: 'b1', device_name: 'host1' }] };
      if (/FROM scheduled_maintenance_runs/.test(text) && /agent_device_id = \$1 AND \(status/.test(text)) return { rows: state.rows };
      throw new Error(`unexpected query: ${text}`);
    },
    createWindow: async (_q, input, by) => { windows.created.push({ input, by }); return { ok: true, window: { id: 'w1' } }; },
    cancelWindow: async (_q, id) => { windows.cancelled.push(id); return true; },
    requestRun: async (args) => { calls.push({ requestRun: args }); return requestResult; },
    fire: async (input) => { fired.push(input); return { fired: true }; },
    audit: async () => {},
  };
}
const row = (over = {}) => ({
  id: 'r1', agent_device_id: DEV, run_at: inMin(-1), dry_run: false, status: 'queued',
  created_by: EMP, suppression_window_id: 'w1', ...over,
});

before(() => { mock.method(console, 'log', () => {}); mock.method(console, 'error', () => {}); mock.method(console, 'warn', () => {}); });
after(() => mock.restoreAll());
beforeEach(() => { deps = makeDeps(); });

const sched = (over = {}) => scheduleRun({ deviceId: DEV, runAt: inMin(60), dryRun: false, reason: 'monthly dnf update', employeeId: EMP, ...over }, deps);

test('schedule validation matrix', async () => {
  assert.equal((await sched({ runAt: inMin(-5) })).body.code, 'RUN_AT_TOO_SOON');
  assert.equal((await sched({ runAt: inMin(1) })).body.code, 'RUN_AT_TOO_SOON');
  assert.equal((await sched({ runAt: inMin(91 * 24 * 60) })).body.code, 'RUN_AT_TOO_FAR');
  assert.equal((await sched({ runAt: 'soon' })).body.code, 'INVALID_RUN_AT');
  assert.equal((await sched({ reason: 'ab' })).body.code, 'INVALID_REASON');
  assert.equal((await sched({ reason: 'x'.repeat(501) })).body.code, 'INVALID_REASON');
  assert.equal((await sched({ dryRun: 'yes' })).body.code, 'INVALID_DRY_RUN');
  assert.equal((await sched({ deviceId: 'nope' })).body.code, 'INVALID_ID');
  state.device.maintenance_window_available = false;
  assert.equal((await sched()).body.code, 'MAINTENANCE_WINDOW_UNAVAILABLE');
  state.device = { maintenance_window_available: true, maintenance_window_dry_run: false };
  assert.equal((await sched({ dryRun: true })).body.code, 'MAINTENANCE_WINDOW_NO_DRY_RUN');
  state.device = null;
  assert.equal((await sched()).status, 404);
  state.device = { maintenance_window_available: true, maintenance_window_dry_run: true };
  state.clash = true;
  assert.equal((await sched()).body.code, 'SCHEDULE_OVERLAP');
  assert.equal(windows.created.length, 0);
});

test('schedule stores the row and creates the alert-suppression window', async () => {
  const res = await sched();
  assert.equal(res.status, 201);
  assert.equal(windows.created.length, 1);
  const { input, by } = windows.created[0];
  assert.equal(by, EMP);
  assert.equal(input.agent_device_id, DEV);
  assert.equal(input.starts_at, inMin(60));
  assert.equal(new Date(input.ends_at) - new Date(input.starts_at), DEFAULT_WINDOW_MS);
  assert.match(input.reason, new RegExp(res.body.data.id));
  const ins = calls.find((c) => /INSERT INTO scheduled_maintenance_runs/.test(c.text));
  assert.equal(ins.params[5], 'w1');
  assert.equal(ins.params[4], EMP);
  assert.equal('suppression_window_id' in res.body.data, false);
});

test('cancel works only while queued and cancels the suppression window', async () => {
  const ok = await cancelRun({ runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', deviceId: DEV, employeeId: EMP }, deps);
  assert.equal(ok.status, 200);
  assert.deepEqual(windows.cancelled, ['w1']);
  state.cancelFound = false; state.existing = true; windows.cancelled = [];
  const late = await cancelRun({ runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', deviceId: DEV, employeeId: EMP }, deps);
  assert.equal(late.status, 409);
  assert.equal(late.body.code, 'RUN_NOT_CANCELLABLE');
  assert.equal(windows.cancelled.length, 0);
  state.existing = false;
  assert.equal((await cancelRun({ runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', deviceId: DEV, employeeId: EMP }, deps)).status, 404);
  assert.equal((await cancelRun({ runId: 'bad', deviceId: DEV, employeeId: EMP }, deps)).status, 400);
});

test('listRuns returns rows without internal window ids', async () => {
  state.rows = [row()];
  const res = await listRuns(DEV, deps);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 1);
  assert.equal('suppression_window_id' in res.body.data[0], false);
});

test('tick dispatches inside the grace once, as the creator; a second tick does nothing', async () => {
  state.rows = [row({ run_at: inMin(-5) })];
  const first = await tickDispatch(deps);
  assert.deepEqual([first.claimed, first.dispatched], [1, 1]);
  const dispatches = calls.filter((c) => c.requestRun);
  assert.equal(dispatches.length, 1);
  assert.deepEqual(dispatches[0].requestRun, { deviceId: DEV, params: { dry_run: false }, employeeId: EMP });
  assert.equal(state.rows[0].command_id, 'cmd-1');
  const second = await tickDispatch(deps);
  assert.equal(second.claimed, 0);
  assert.equal(calls.filter((c) => c.requestRun).length, 1);
});

test('a lost claim race dispatches nothing', async () => {
  state.rows = [row()];
  const q = deps.query;
  deps.query = async (text, params) => {
    if (/SET status = 'dispatched'/.test(text)) return { rows: [] };
    return q(text, params);
  };
  assert.equal((await tickDispatch(deps)).claimed, 0);
  assert.equal(calls.filter((c) => c.requestRun).length, 0);
});

test('past the grace the run is missed, alerted, window cancelled, no command', async () => {
  state.rows = [row({ run_at: new Date(NOW.getTime() - GRACE_MS - 60000).toISOString() })];
  const res = await tickDispatch(deps);
  assert.equal(res.missed, 1);
  assert.equal(state.rows[0].status, 'missed');
  assert.equal(calls.filter((c) => c.requestRun).length, 0);
  assert.deepEqual(windows.cancelled, ['w1']);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].check_type, MISSED_CHECK_TYPE);
  assert.equal(fired[0].severity, 'warning');
  assert.equal(fired[0].bypassMaintenanceSuppression, true);
  assert.equal(fired[0].payload.dedupe_key, 'run:r1');
});

test('dispatch-time refusal marks the run failed and alerts', async () => {
  state.rows = [row()];
  requestResult = { status: 409, body: { success: false, code: 'MAINTENANCE_WINDOW_UNAVAILABLE', message: 'This device does not report a maintenance window.' } };
  const res = await tickDispatch(deps);
  assert.equal(res.failed, 1);
  assert.equal(state.rows[0].status, 'failed');
  assert.match(state.rows[0].outcome_note, /MAINTENANCE_WINDOW_UNAVAILABLE/);
  assert.equal(fired[0].check_type, FAILED_CHECK_TYPE);
  assert.equal(fired[0].severity, 'warning');
});

test('alert dedupe: an already-alerted run raises nothing more', async () => {
  state.rows = [row({ run_at: new Date(NOW.getTime() - GRACE_MS - 60000).toISOString() })];
  state.alertSeen = true;
  await tickDispatch(deps);
  assert.equal(fired.length, 0);
});

test('completion marks done without an alert; failure marks failed and alerts critical', async () => {
  state.rows = [row({ status: 'dispatched', command_id: 'c1' })];
  state.command = { id: 'c1', agent_device_id: DEV, command_type: 'run_maintenance_window', status: 'completed', error_message: null };
  assert.equal((await onCommandFinished('c1', deps)).status, 'done');
  assert.equal(state.rows[0].status, 'done');
  assert.equal(fired.length, 0);

  state.rows = [row({ status: 'dispatched', command_id: 'c2' })];
  state.command = { id: 'c2', agent_device_id: DEV, command_type: 'run_maintenance_window', status: 'failed', error_message: 'no result reported' };
  await onCommandFinished('c2', deps);
  assert.equal(state.rows[0].status, 'failed');
  assert.equal(fired[0].severity, 'critical');
  assert.equal(fired[0].payload.dedupe_key, 'run:r1');
});

test('failed dry run and never-ran (cancelled) commands alert at warning', async () => {
  state.rows = [row({ status: 'dispatched', command_id: 'c3', dry_run: true })];
  state.command = { id: 'c3', agent_device_id: DEV, command_type: 'run_maintenance_window', status: 'failed', error_message: 'x' };
  await onCommandFinished('c3', deps);
  state.rows = [row({ status: 'dispatched', command_id: 'c4' })];
  state.command = { id: 'c4', agent_device_id: DEV, command_type: 'run_maintenance_window', status: 'cancelled', error_message: 'not picked up' };
  await onCommandFinished('c4', deps);
  assert.deepEqual(fired.map((f) => f.severity), ['warning', 'warning']);
});

test('manual (unscheduled) failed run alerts, deduped on the command id; other commands ignored', async () => {
  state.command = { id: 'm1', agent_device_id: DEV, command_type: 'run_maintenance_window', command_params: '{"dry_run":false}', status: 'failed', error_message: 'boom' };
  await onCommandFinished('m1', deps);
  assert.equal(fired[0].payload.dedupe_key, 'cmd:m1');
  assert.equal(fired[0].severity, 'critical');
  state.command = { id: 'm2', agent_device_id: DEV, command_type: 'ping', status: 'failed' };
  assert.equal((await onCommandFinished('m2', deps)).handled, false);
  state.command = { id: 'm3', agent_device_id: DEV, command_type: 'run_maintenance_window', status: 'executing' };
  assert.equal((await onCommandFinished('m3', deps)).handled, false);
  assert.equal(fired.length, 1);
});

test('tick sweeps stale maintenance commands so a silent run still alerts', async () => {
  const swept = [];
  deps.expireStale = async (id) => { swept.push(id); };
  state.openDevices = [DEV];
  await tickDispatch(deps);
  assert.deepEqual(swept, [DEV]);
});

// ---- suppression: a flagged alert escapes the run's own window, an ordinary one does not ----
test('processHealthCheckResult: ordinary alerts stay suppressed, bypass-flagged ones are routed', async () => {
  const routed = [];
  let suppressedMarks = 0;
  mock.method(alertNotificationService, 'routeAlert', async (id) => { routed.push(id); });
  mock.method(pg.Pool.prototype, 'query', async (text) => {
    if (/INSERT INTO alert_history/.test(text)) return { rows: [{ id: 99 }] };
    if (/SELECT business_id FROM agent_devices/.test(text)) return { rows: [{ business_id: 'b1' }] };
    if (/FROM maintenance_windows/.test(text)) return { rows: [{ id: 'w1' }] };
    if (/UPDATE alert_history SET suppressed_by_maintenance/.test(text)) { suppressedMarks += 1; return { rows: [] }; }
    return { rows: [] };
  });
  try {
    const base = { agent_device_id: DEV, business_id: 'b1', check_type: 'x_check', severity: 'warning', payload: {}, skipDedupe: true, alertConfigId: 1 };
    const normal = await alertEscalationService.processHealthCheckResult(base);
    assert.equal(normal.fired, false);
    assert.match(normal.reason, /suppressed/);
    assert.equal(suppressedMarks, 1);
    const flagged = await alertEscalationService.processHealthCheckResult({ ...base, bypassMaintenanceSuppression: true });
    assert.equal(flagged.fired, true);
    assert.equal(suppressedMarks, 1);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(routed, [99]);
  } finally {
    mock.method(pg.Pool.prototype, 'query', async () => ({ rows: [] }));
  }
});

// ---- routes ----
const findLayer = (method, path) => maintenanceScheduleRouter.stack.find(
  (l) => l.route && l.route.path === path && l.route.methods[method]
);
const SCHEDULE = '/:agent_id/maintenance-window/schedule';

test('routes: every route is behind auth, employee-only and the maintenance permission', () => {
  for (const [method, path] of [['post', SCHEDULE], ['get', SCHEDULE], ['delete', `${SCHEDULE}/:run_id`]]) {
    const names = findLayer(method, path).route.stack.map((l) => l.handle.name);
    assert.equal(names.length, 4, `${method} ${path}`);
    const handles = findLayer(method, path).route.stack.map((l) => l.handle);
    assert.equal(handles[0], authMiddleware);
    assert.equal(handles[1], requireEmployee);
  }
});

test('routes: the permission middleware refuses callers without the permission', async () => {
  mock.method(permissionService, 'checkPermission', async () => false);
  mock.method(permissionService, 'getUserRoles', async () => []);
  mock.method(permissionService, 'logPermissionAttempt', async () => {});
  try {
    const permission = findLayer('post', SCHEDULE).route.stack[2].handle;
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    let nexted = false;
    await permission({ session: { userId: EMP }, user: { id: EMP }, params: {}, headers: {}, ip: '1.1.1.1', get: () => '' }, res, () => { nexted = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(nexted, false);
  } finally {
    permissionService.checkPermission.mock.restore();
    permissionService.getUserRoles.mock.restore();
    permissionService.logPermissionAttempt.mock.restore();
  }
});

test('routes: input validation happens before the service is reached', async () => {
  const handler = (m, p) => { const s = findLayer(m, p).route.stack; return s[s.length - 1].handle; };
  const mk = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
  const bad = mk();
  await handler('post', SCHEDULE)({ params: { agent_id: "x'; DROP TABLE a;--" }, body: {}, user: { id: EMP } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.code, 'INVALID_ID');
  const badRun = mk();
  await handler('delete', `${SCHEDULE}/:run_id`)({ params: { agent_id: DEV, run_id: 'nope' }, user: { id: EMP } }, badRun);
  assert.equal(badRun.statusCode, 400);
  const badList = mk();
  await handler('get', SCHEDULE)({ params: { agent_id: '1' }, user: { id: EMP } }, badList);
  assert.equal(badList.statusCode, 400);
});

test('interrupted dispatch: dispatched 6 min ago without a command fails once, alerts, cancels window', async () => {
  state.rows = [row({ status: 'dispatched', run_at: inMin(-10), dispatched_at: inMin(-6) })];
  const first = await tickDispatch(deps);
  assert.equal(first.interrupted, 1);
  assert.equal(state.rows[0].status, 'failed');
  assert.match(state.rows[0].outcome_note, /interrupted/);
  assert.deepEqual(windows.cancelled, ['w1']);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].check_type, FAILED_CHECK_TYPE);
  assert.equal(fired[0].severity, 'warning');
  assert.equal(fired[0].payload.dedupe_key, 'run:r1');
  const second = await tickDispatch(deps);
  assert.equal(second.interrupted, 0);
  assert.equal(fired.length, 1);
});

test('interrupted dispatch: 4 min old or already holding a command is left alone', async () => {
  state.rows = [
    row({ id: 'r1', status: 'dispatched', dispatched_at: inMin(-4) }),
    row({ id: 'r2', status: 'dispatched', dispatched_at: inMin(-30), command_id: 'c9' }),
  ];
  const res = await tickDispatch(deps);
  assert.equal(res.interrupted, 0);
  assert.deepEqual(state.rows.map((r) => r.status), ['dispatched', 'dispatched']);
  assert.equal(fired.length, 0);
});
