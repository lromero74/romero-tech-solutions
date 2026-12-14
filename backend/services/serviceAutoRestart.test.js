import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideAutoRestart, judgeOutcome, runServiceAutoRestartSweep, effectiveRestartCount } from './serviceAutoRestart.js';

const T0 = Date.parse('2026-12-13T12:00:00Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const DEV = {
  id: 'd1', business_id: 'b1', device_name: 'Front Desk PC', is_active: true, soft_delete: false,
  monitoring_enabled: true, is_trial: false, service_restart_enabled: true, auto_restart_enabled: true,
  auto_restart_enabled_by: 'e1',
};
const svc = (o = {}) => ({ name: 'Spooler', status: 'stopped', severity: 'critical', last_checked: at(0), ...o });
const base = (o = {}) => ({
  nowMs: T0, device: DEV, metricsAt: at(-1), inMaintenance: false, openCommand: false,
  service: svc(), state: { down_since: at(-5), attempts: 0, last_attempt_at: null, gave_up: false }, ...o,
});
const act = (o) => decideAutoRestart(base(o)).action;

test('decideAutoRestart (fake clock, table-driven)', () => {
  const rows = [
    ['down exactly 5 min -> attempt', {}, 'attempt'],
    ['down 4m59s -> skip', { state: { down_since: new Date(T0 - 299000).toISOString(), attempts: 0 } }, 'skip'],
    ['first fresh down observation -> mark_down', { state: null }, 'mark_down'],
    ['state without down_since -> mark_down', { state: { attempts: 0 } }, 'mark_down'],
    ['manual switch off', { device: { ...DEV, service_restart_enabled: false } }, 'skip'],
    ['auto switch off', { device: { ...DEV, auto_restart_enabled: false } }, 'skip'],
    ['no authorizing employee', { device: { ...DEV, auto_restart_enabled_by: null } }, 'skip'],
    ['inactive', { device: { ...DEV, is_active: false } }, 'skip'],
    ['soft deleted', { device: { ...DEV, soft_delete: true } }, 'skip'],
    ['monitoring off', { device: { ...DEV, monitoring_enabled: false } }, 'skip'],
    ['trial', { device: { ...DEV, is_trial: true } }, 'skip'],
    ['metrics exactly 3 min old still counts', { metricsAt: at(-3) }, 'attempt'],
    ['metrics older than 3 min -> silent agent', { metricsAt: new Date(T0 - 181000).toISOString() }, 'skip'],
    ['no metrics time', { metricsAt: null }, 'skip'],
    ['warning severity ignored', { service: svc({ severity: 'warning' }) }, 'skip'],
    ['info severity ignored', { service: svc({ severity: 'info' }) }, 'skip'],
    ['failed counts as down', { service: svc({ status: 'failed' }) }, 'attempt'],
    ['stopped + auto-start + warning -> attempt', { service: svc({ severity: 'warning', enabled: true }) }, 'attempt'],
    ['stopped + auto-start + critical -> attempt', { service: svc({ enabled: true }) }, 'attempt'],
    ['stopped + auto-start + warning, first sight -> mark_down', { service: svc({ severity: 'warning', enabled: true }), state: null }, 'mark_down'],
    ['stopped + auto-start + warning, 4m59s -> skip', { service: svc({ severity: 'warning', enabled: true }), state: { down_since: new Date(T0 - 299000).toISOString(), attempts: 0 } }, 'skip'],
    ['stopped + demand-start (enabled false) + warning -> skip', { service: svc({ severity: 'warning', enabled: false }) }, 'skip'],
    ['stopped + enabled missing + warning -> skip', { service: svc({ severity: 'warning' }) }, 'skip'],
    ['stopped + enabled "true" string -> skip', { service: svc({ severity: 'warning', enabled: 'true' }) }, 'skip'],
    ['failed + auto-start + warning -> skip', { service: svc({ severity: 'warning', status: 'failed', enabled: true }) }, 'skip'],
    ['failed + critical, enabled false -> attempt', { service: svc({ status: 'failed', enabled: false }) }, 'attempt'],
    ['auto-start stopped but stale observation -> skip', { service: svc({ severity: 'warning', enabled: true, last_checked: at(-8) }) }, 'skip'],
    ['auto-start stopped in maintenance -> skip', { service: svc({ severity: 'warning', enabled: true }), inMaintenance: true }, 'skip'],
    ['auto-start running with state -> reset', { service: svc({ severity: 'warning', enabled: true, status: 'running' }), state: { attempts: 1, down_since: at(-9) } }, 'reset'],
    ['unknown status ignored', { service: svc({ status: 'starting' }) }, 'skip'],
    ['stale service observation -> skip', { service: svc({ last_checked: at(-8) }) }, 'skip'],
    ['missing last_checked -> skip', { service: svc({ last_checked: undefined }) }, 'skip'],
    ['maintenance active -> skip', { inMaintenance: true }, 'skip'],
    ['maintenance does not start the down clock', { inMaintenance: true, state: null }, 'skip'],
    ['open restart command -> skip', { openCommand: true }, 'skip'],
    ['attempt 59 min ago -> hourly limit', { state: { down_since: at(-90), attempts: 1, last_attempt_at: at(-59) } }, 'skip'],
    ['attempt exactly 60 min ago -> allowed', { state: { down_since: at(-90), attempts: 1, last_attempt_at: at(-60) } }, 'attempt'],
    ['2 failed attempts -> gave up', { state: { down_since: at(-300), attempts: 2, last_attempt_at: at(-200) } }, 'skip'],
    ['gave_up flag -> skip', { state: { down_since: at(-300), attempts: 1, last_attempt_at: at(-200), gave_up: true } }, 'skip'],
    ['running with state -> reset', { service: svc({ status: 'running' }), state: { attempts: 1, down_since: at(-9) } }, 'reset'],
    ['running without state -> skip', { service: svc({ status: 'running' }), state: null }, 'skip'],
    ['running but device not eligible -> skip', { service: svc({ status: 'running' }), device: { ...DEV, auto_restart_enabled: false } }, 'skip'],
  ];
  for (const [name, o, want] of rows) assert.equal(act(o), want, name);
  const d = decideAutoRestart(base({ state: { down_since: at(-7), attempts: 1, last_attempt_at: at(-70) } }));
  assert.deepEqual([d.downMinutes, d.attemptNo], [7, 2]);
});

test('judgeOutcome', () => {
  const rows = [
    [{ status: 'pending' }, null], [{ status: 'delivered' }, null], [{ status: 'executing' }, null], [undefined, null],
    [{ status: 'completed', stdout: '{"status_after":"running"}' }, true],
    [{ status: 'completed', stdout: '{"status_after":"stopped"}' }, false],
    [{ status: 'completed', stdout: 'garbage' }, false],
    [{ status: 'completed', stdout: null }, false],
    [{ status: 'failed', error_message: 'boom' }, false],
    [{ status: 'timeout' }, false],
  ];
  for (const [cmd, want] of rows) {
    const v = judgeOutcome(cmd);
    assert.equal(v === null ? null : v.success, want, JSON.stringify(cmd));
  }
});

// Fake DB dispatching on SQL text.
function world({ device = DEV, services = [svc()], collectedAt = at(-1), inMaint = false, states = [], open = [], cmds = [], queued = true } = {}) {
  const w = { fired: [], audits: [], queueCalls: [], upserts: [], resolved: [], nowMin: 0 };
  w.deps = {
    now: () => new Date(T0 + w.nowMin * 60000),
    query: async (sql, p) => {
      if (/FROM agent_devices d/.test(sql)) return { rows: [{ ...device, collected_at: collectedAt, services_data: JSON.stringify(services), in_maintenance: inMaint }] };
      if (/FROM service_recovery_state/.test(sql)) return { rows: states };
      if (/command_params->>'service'/.test(sql)) return { rows: open };
      if (/FROM agent_commands WHERE id = ANY/.test(sql)) return { rows: cmds };
      if (/INSERT INTO service_recovery_state/.test(sql)) { w.upserts.push(p); return { rows: [] }; }
      throw new Error('unexpected sql ' + sql);
    },
    queueRestart: async (a) => { w.queueCalls.push(a); return queued; },
    fire: async (i) => { w.fired.push(i); },
    audit: async (a) => { w.audits.push(a); },
    resolve: async (i) => { w.resolved.push(i); },
  };
  return w;
}
const state = (o = {}) => ({ agent_device_id: 'd1', service_name: 'Spooler', down_since: at(-6), attempts: 0, last_attempt_at: null, last_command_id: null, gave_up: false, ...o });

test('sweep: first sight marks down, attempts nothing', async () => {
  const w = world();
  const r = await runServiceAutoRestartSweep(w.deps);
  assert.equal(r.attempts, 0);
  assert.equal(w.queueCalls.length, 0);
  assert.equal(w.upserts.length, 1);
  assert.equal(w.upserts[0][2], at(0));
});

test('sweep: due attempt queues once, audits with the enabling employee, alerts, stores state', async () => {
  const w = world({ states: [state()] });
  w.nowMin = 0;
  const r = await runServiceAutoRestartSweep(w.deps);
  assert.equal(r.attempts, 1);
  assert.equal(w.queueCalls.length, 1);
  assert.equal(w.queueCalls[0].employeeId, 'e1');
  assert.equal(w.queueCalls[0].service, 'Spooler');
  assert.equal(w.audits.length, 1);
  const a = w.audits[0];
  assert.equal(a.actionType, 'service_auto_restart.attempt');
  assert.equal(a.actorEmployeeId, 'e1');
  assert.deepEqual(a.payload, { command_id: w.queueCalls[0].commandId, service: 'Spooler', automatic: true, down_minutes: 6, attempt_no: 1 });
  assert.equal(w.fired.length, 1);
  assert.equal(w.fired[0].check_type, 'service_auto_restart');
  assert.match(w.fired[0].description, /Front Desk PC.*"Spooler".*restarting it automatically/);
  const up = w.upserts.at(-1);
  assert.equal(up[4], at(0));
  assert.equal(up[5], w.queueCalls[0].commandId);
});

test('sweep: insert conflict (already open) is a skip, not an error, no alert', async () => {
  const w = world({ states: [state()], queued: false });
  const r = await runServiceAutoRestartSweep(w.deps);
  assert.equal(r.attempts, 0);
  assert.equal(w.fired.length, 0);
  assert.equal(w.upserts.length, 0);
});

test('sweep: open command blocks; hourly limit blocks; maintenance blocks', async () => {
  let w = world({ states: [state()], open: [{ agent_device_id: 'd1', service: 'Spooler' }] });
  await runServiceAutoRestartSweep(w.deps);
  assert.equal(w.queueCalls.length, 0);
  w = world({ states: [state({ attempts: 1, last_attempt_at: at(-30) })] });
  await runServiceAutoRestartSweep(w.deps);
  assert.equal(w.queueCalls.length, 0);
  w = world({ states: [state()], inMaint: true });
  await runServiceAutoRestartSweep(w.deps);
  assert.equal(w.queueCalls.length, 0);
});

test('sweep: stale metrics do nothing at all', async () => {
  const w = world({ states: [state()], collectedAt: at(-10) });
  await runServiceAutoRestartSweep(w.deps);
  assert.equal(w.queueCalls.length, 0);
  assert.equal(w.upserts.length, 0);
});

test('sweep: success outcome -> no alert, outcome audited, attempt alert resolved, attempts reset', async () => {
  const w = world({
    services: [svc({ status: 'running' })],
    states: [state({ attempts: 1, last_attempt_at: at(-2), last_command_id: 'c1' })],
    cmds: [{ id: 'c1', status: 'completed', stdout: '{"status_after":"running"}' }],
  });
  const r = await runServiceAutoRestartSweep(w.deps);
  assert.equal(r.outcomes, 1);
  assert.equal(w.fired.length, 0);
  assert.equal(w.resolved.length, 1);
  assert.equal(w.resolved[0].check_type, 'service_auto_restart');
  const a = w.audits.find((x) => x.actionType === 'service_auto_restart.outcome');
  assert.equal(a.actorEmployeeId, 'e1');
  assert.deepEqual(a.payload, { command_id: 'c1', service: 'Spooler', automatic: true, success: true, detail: 'running', attempts: 0, gave_up: false });
  assert.deepEqual([w.upserts[0][3], w.upserts[0][5]], [0, null]);
});

test('sweep: failure outcome is audited and leaves the attempt alert open', async () => {
  const w = world({
    states: [state({ last_attempt_at: at(-2), last_command_id: 'c1' })],
    cmds: [{ id: 'c1', status: 'failed', error_message: 'access denied' }],
  });
  await runServiceAutoRestartSweep(w.deps);
  assert.equal(w.resolved.length, 0);
  const a = w.audits.find((x) => x.actionType === 'service_auto_restart.outcome');
  assert.deepEqual(a.payload, { command_id: 'c1', service: 'Spooler', automatic: true, success: false, detail: 'access denied', attempts: 1, gave_up: false });
});

test('sweep: failure that arrives while the service is running again: audited only, no alert, no attempt counted', async () => {
  const w = world({
    services: [svc({ status: 'running' })],
    states: [state({ attempts: 0, last_attempt_at: at(-2), last_command_id: 'c1' })],
    cmds: [{ id: 'c1', status: 'timeout' }],
  });
  await runServiceAutoRestartSweep(w.deps);
  assert.equal(w.fired.length, 0);
  const a = w.audits.find((x) => x.actionType === 'service_auto_restart.outcome');
  assert.equal(a.payload.success, false);
  assert.equal(a.payload.detail, 'service was running again before the result arrived');
  assert.equal(a.payload.attempts, 0);
});

test('sweep: failed outcome -> critical alert, attempts+1; second failure gives up; no further attempt', async () => {
  let w = world({
    states: [state({ attempts: 0, last_attempt_at: at(-2), last_command_id: 'c1' })],
    cmds: [{ id: 'c1', status: 'failed', error_message: 'access denied' }],
  });
  await runServiceAutoRestartSweep(w.deps);
  assert.equal(w.fired[0].severity, 'critical');
  assert.match(w.fired[0].description, /still down.*attempt 1 of 2.*access denied/);
  assert.deepEqual([w.upserts[0][3], w.upserts[0][6]], [1, false]);

  w = world({
    states: [state({ attempts: 1, down_since: at(-120), last_attempt_at: at(-70), last_command_id: 'c2' })],
    cmds: [{ id: 'c2', status: 'completed', stdout: '{"status_after":"stopped"}' }],
  });
  await runServiceAutoRestartSweep(w.deps);
  assert.deepEqual([w.upserts[0][3], w.upserts[0][6]], [2, true]);
  assert.match(w.fired[0].description, /will not try again/);
  assert.equal(w.queueCalls.length, 0);
});

test('sweep: outcome of a still-open command is not recorded yet', async () => {
  const w = world({
    states: [state({ last_attempt_at: at(-1), last_command_id: 'c1' })],
    cmds: [{ id: 'c1', status: 'executing' }],
    open: [{ agent_device_id: 'd1', service: 'Spooler' }],
  });
  const r = await runServiceAutoRestartSweep(w.deps);
  assert.equal(r.outcomes, 0);
  assert.equal(w.fired.length, 0);
});

test('sweep: seeing the service running resets the budget and resolves the alert', async () => {
  const w = world({ services: [svc({ status: 'running' })], states: [state({ attempts: 2, gave_up: true, last_attempt_at: at(-100) })] });
  await runServiceAutoRestartSweep(w.deps);
  assert.deepEqual([w.upserts[0][2], w.upserts[0][3], w.upserts[0][4], w.upserts[0][6]], [null, 0, null, false]);
  assert.equal(w.resolved.length, 1);
});

test('sweep: no eligible devices -> nothing queried further', async () => {
  const w = world();
  w.deps.query = async () => ({ rows: [] });
  assert.deepEqual(await runServiceAutoRestartSweep(w.deps), { attempts: 0, outcomes: 0, skipped: 0 });
});

// --- flap guard: at most 2 successful automatic restarts per device+service per rolling 24 h ---------

const HOUR = 60;
const DOWN_STATE = (o = {}) => state({ down_since: at(-6), restarts_in_window: 0, restarts_window_start: null, flap_alerted: false, ...o });

test('decideAutoRestart: flap guard table', () => {
  const win = (n, startMin, extra = {}) => ({ down_since: at(-6), attempts: 0, last_attempt_at: null, gave_up: false,
    restarts_in_window: n, restarts_window_start: at(startMin), flap_alerted: false, ...extra });
  const rows = [
    ['0 restarts -> attempt', win(0, -60), 'attempt', undefined],
    ['1 restart in window -> still allowed', win(1, -60), 'attempt', undefined],
    ['2 restarts in window -> paused, alert', win(2, -60), 'paused', true],
    ['2 restarts, already alerted -> paused, no alert', win(2, -60, { flap_alerted: true }), 'paused', false],
    ['window 23h59m old -> still paused', win(2, -(24 * HOUR - 1)), 'paused', true],
    ['window exactly 24h old -> expired, attempt', win(2, -24 * HOUR), 'attempt', undefined],
    ['window missing start -> attempt', win(2, -60, { restarts_window_start: null }), 'attempt', undefined],
  ];
  for (const [name, st, action, alert] of rows) {
    const d = decideAutoRestart(base({ state: st }));
    assert.equal(d.action, action, name);
    assert.equal(d.alert, alert, name);
    if (action === 'paused') assert.equal(d.reason, 'flapping_paused', name);
  }
  assert.equal(effectiveRestartCount(null, T0), 0);
});

// Stateful world: upserts are folded back into the rows the next sweep reads; services/cmds are mutable.
function statefulWorld(initial) {
  const w = world({ states: [initial] });
  w.services = [svc()];
  w.cmds = [];
  const inner = w.deps.query;
  w.deps.query = async (sql, p) => {
    if (/FROM agent_devices d/.test(sql)) return { rows: [{ ...DEV, collected_at: at(w.nowMin - 1), services_data: JSON.stringify(w.services.map((x) => ({ ...x, last_checked: at(w.nowMin) }))), in_maintenance: false }] };
    if (/FROM service_recovery_state/.test(sql)) return { rows: [w.row] };
    if (/FROM agent_commands WHERE id = ANY/.test(sql)) return { rows: w.cmds };
    if (/INSERT INTO service_recovery_state/.test(sql)) {
      const [, , down_since, attempts, last_attempt_at, last_command_id, gave_up, restarts_in_window, restarts_window_start, flap_alerted] = p;
      w.row = { agent_device_id: 'd1', service_name: 'Spooler', down_since, attempts, last_attempt_at, last_command_id, gave_up, restarts_in_window, restarts_window_start, flap_alerted };
      return { rows: [] };
    }
    return inner(sql, p);
  };
  w.row = initial;
  w.sweep = () => runServiceAutoRestartSweep(w.deps);
  // Complete the restart the sweep just queued as a success.
  w.succeed = () => { w.cmds = [{ id: w.row.last_command_id, status: 'completed', stdout: '{"status_after":"running"}' }]; };
  w.fail = () => { w.cmds = [{ id: w.row.last_command_id, status: 'failed', error_message: 'denied' }]; };
  return w;
}
const pausedAudits = (w) => w.audits.filter((a) => a.actionType === 'service_auto_restart.paused');
const pausedAlerts = (w) => w.fired.filter((a) => a.label === 'Service keeps stopping');

// Drive one full cycle: service down >5 min -> attempt -> success -> seen running -> down again.
async function cycle(w, startMin) {
  w.nowMin = startMin; w.services = [svc()];
  await w.sweep(); // attempt (down_since already old enough)
  w.succeed();
  w.nowMin = startMin + 1; w.services = [svc({ status: 'running' })];
  await w.sweep(); // records success, then reset on seeing it running
  w.nowMin = startMin + 2; w.services = [svc()];
  await w.sweep(); // down again: mark_down
}

test('flap guard: 2 successful restarts allowed, 3rd blocked with exactly one alert and one audit', async () => {
  const w = statefulWorld(DOWN_STATE());
  w.nowMin = 0;
  await w.sweep();
  assert.equal(w.queueCalls.length, 1, '1st restart allowed');
  w.succeed(); w.nowMin = 1; w.services = [svc({ status: 'running' })];
  await w.sweep();
  assert.equal(w.row.restarts_in_window, 1);
  w.nowMin = 2; w.services = [svc()]; await w.sweep(); // mark_down
  w.nowMin = 8; await w.sweep();
  assert.equal(w.queueCalls.length, 2, '2nd restart (10 min later) allowed');
  w.succeed(); w.nowMin = 9; w.services = [svc({ status: 'running' })];
  await w.sweep();
  assert.equal(w.row.restarts_in_window, 2);
  w.nowMin = 10; w.services = [svc()]; await w.sweep(); // mark_down
  for (const m of [16, 17, 18, 100, 500]) { w.nowMin = m; await w.sweep(); }
  assert.equal(w.queueCalls.length, 2, '3rd attempt blocked');
  assert.equal(pausedAlerts(w).length, 1);
  assert.equal(pausedAudits(w).length, 1);
  assert.equal(pausedAlerts(w)[0].severity, 'critical');
  assert.match(pausedAlerts(w)[0].description, /"Spooler" keeps stopping.*twice in 24 hours.*paused.*check why it stops/);
  assert.deepEqual(pausedAudits(w)[0].payload, { service: 'Spooler', automatic: true, restarts_in_window: 2, window_started_at: at(1) });
  assert.equal(w.row.flap_alerted, true);
});

test('flap guard: seeing the service running does not clear the counter, window or alerted flag', async () => {
  const w = statefulWorld(DOWN_STATE({ restarts_in_window: 2, restarts_window_start: at(-30), flap_alerted: true, attempts: 1 }));
  w.nowMin = 0; w.services = [svc({ status: 'running' })];
  await w.sweep();
  assert.equal(w.row.attempts, 0);
  assert.equal(w.row.restarts_in_window, 2);
  assert.equal(w.row.restarts_window_start, at(-30));
  assert.equal(w.row.flap_alerted, true);
});

test('flap guard: after 24 h from window start attempts resume, counting restarts at 1, flap_alerted reset', async () => {
  const w = statefulWorld(DOWN_STATE({ restarts_in_window: 2, restarts_window_start: at(0), flap_alerted: true, down_since: at(24 * HOUR - 10) }));
  w.nowMin = 24 * HOUR - 1; await w.sweep();
  assert.equal(w.queueCalls.length, 0, 'still paused 1 min before expiry');
  w.nowMin = 24 * HOUR; await w.sweep();
  assert.equal(w.queueCalls.length, 1, 'attempt resumes at 24 h');
  assert.equal(w.row.flap_alerted, false, 'expiry resets flap_alerted on the next write');
  assert.equal(w.row.restarts_window_start, null);
  w.succeed(); w.nowMin = 24 * HOUR + 1; w.services = [svc({ status: 'running' })];
  await w.sweep();
  assert.equal(w.row.restarts_in_window, 1, 'new window starts at 1');
  assert.equal(w.row.restarts_window_start, at(24 * HOUR + 1));
  assert.equal(w.row.flap_alerted, false);
  assert.equal(pausedAlerts(w).length, 0);
});

test('flap guard: a failed restart does not count toward the window', async () => {
  const w = statefulWorld(DOWN_STATE());
  w.nowMin = 0; await w.sweep();
  w.fail(); w.nowMin = 1; await w.sweep();
  assert.equal(w.row.restarts_in_window, 0);
  assert.equal(w.row.restarts_window_start, null);
  assert.equal(w.row.attempts, 1);
});

test('flap guard: third restart after a fresh window is paused again with its own single alert', async () => {
  const w = statefulWorld(DOWN_STATE({ restarts_in_window: 2, restarts_window_start: at(-60), flap_alerted: false }));
  w.nowMin = 0; await w.sweep(); await w.sweep();
  assert.equal(pausedAlerts(w).length, 1);
  assert.equal(pausedAudits(w).length, 1);
});
