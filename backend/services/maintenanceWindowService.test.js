import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findActiveWindow, isInMaintenance, markAlertIfSuppressed, validateWindowInput,
  createWindow, cancelWindow, listWindowsForDevice, MAX_DURATION_MS,
} from './maintenanceWindowService.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const A = '11111111-1111-4111-8111-111111111111';
const B1 = '22222222-2222-4222-8222-222222222222';
const B2 = '33333333-3333-4333-8333-333333333333';
const T = (iso) => new Date(iso);

// In-memory store implementing the SQL semantics of findActiveWindow.
function store(windows) {
  const calls = [];
  const q = async (sql, params) => {
    calls.push({ sql, params });
    if (/FROM maintenance_windows/.test(sql) && /starts_at <= \$3/.test(sql)) {
      const [agent, biz, at] = params;
      const hit = windows
        .filter(w => !w.cancelled_at && w.starts_at <= at && w.ends_at > at &&
          (w.agent_device_id === agent || (w.agent_device_id == null && (w.business_id == null || w.business_id === biz))))
        .sort((x, y) => y.ends_at - x.ends_at)[0];
      return { rows: hit ? [hit] : [] };
    }
    if (/FROM agent_devices/.test(sql)) return { rows: params[0] === A ? [{ business_id: B1 }] : [] };
    return { rows: [], calls };
  };
  q.calls = calls;
  return q;
}
const w = (o) => ({ id: 'w' + Math.random(), business_id: B1, agent_device_id: null, starts_at: T('2026-12-06T10:00:00Z'), ends_at: T('2026-12-06T12:00:00Z'), cancelled_at: null, ...o });

test('boundaries: start inclusive, end exclusive', async () => {
  const q = store([w({ agent_device_id: A })]);
  assert.equal(await isInMaintenance(q, A, B1, T('2026-12-06T09:59:59Z')), false);
  assert.equal(await isInMaintenance(q, A, B1, T('2026-12-06T10:00:00Z')), true);
  assert.equal(await isInMaintenance(q, A, B1, T('2026-12-06T11:59:59Z')), true);
  assert.equal(await isInMaintenance(q, A, B1, T('2026-12-06T12:00:00Z')), false);
});
test('cancelled windows ignored', async () => {
  const q = store([w({ agent_device_id: A, cancelled_at: T('2026-12-06T09:00:00Z') })]);
  assert.equal(await isInMaintenance(q, A, B1, T('2026-12-06T11:00:00Z')), false);
});
test('device vs business scope', async () => {
  const at = T('2026-12-06T11:00:00Z');
  assert.equal(await isInMaintenance(store([w({ agent_device_id: A })]), 'other-device', B1, at), false);
  assert.equal(await isInMaintenance(store([w({})]), A, B1, at), true);          // business-wide
  assert.equal(await isInMaintenance(store([w({})]), A, B2, at), false);         // other business
});
test('NULL-business staff window covers all businesses', async () => {
  const q = store([w({ business_id: null })]);
  const at = T('2026-12-06T11:00:00Z');
  assert.equal(await isInMaintenance(q, A, B1, at), true);
  assert.equal(await isInMaintenance(q, A, B2, at), true);
});
test('overlapping windows: returns the one ending latest', async () => {
  const q = store([w({ id: 'short', agent_device_id: A, ends_at: T('2026-12-06T11:30:00Z') }), w({ id: 'long', agent_device_id: A })]);
  assert.equal((await findActiveWindow(q, A, B1, T('2026-12-06T11:00:00Z'))).id, 'long');
});
test('markAlertIfSuppressed flags row when covered, no UPDATE otherwise, fails open on error', async () => {
  const q = store([w({ id: 'win1', agent_device_id: A })]);
  assert.equal(await markAlertIfSuppressed(q, 7, A, T('2026-12-06T11:00:00Z')), true);
  const upd = q.calls.find(c => /UPDATE alert_history/.test(c.sql));
  assert.deepEqual(upd.params, [7, 'win1']);
  const q2 = store([]);
  assert.equal(await markAlertIfSuppressed(q2, 7, A, T('2026-12-06T11:00:00Z')), false);
  assert.equal(q2.calls.some(c => /UPDATE alert_history/.test(c.sql)), false);
  const origErr = console.error; console.error = () => {};
  try { assert.equal(await markAlertIfSuppressed(async () => { throw new Error('db'); }, 7, A), false); }
  finally { console.error = origErr; }
});
test('validateWindowInput', () => {
  const now = T('2026-12-06T00:00:00Z');
  const ok = { agent_device_id: A, starts_at: '2026-12-06T10:00:00Z', ends_at: '2026-12-06T12:00:00Z', reason: '  Patching  ' };
  const r = validateWindowInput(ok, now);
  assert.equal(r.ok, true); assert.equal(r.value.reason, 'Patching');
  const bad = (o) => validateWindowInput({ ...ok, ...o }, now);
  assert.equal(bad({ agent_device_id: "x'; DROP TABLE a;--" }).ok, false);
  assert.equal(bad({ agent_device_id: undefined }).ok, false);
  assert.equal(bad({ ends_at: '2026-12-06T10:00:00Z' }).ok, false);
  assert.equal(bad({ ends_at: '2026-12-20T10:00:00Z' }).ok, false);
  assert.equal(bad({ starts_at: 'nope' }).ok, false);
  assert.equal(bad({ reason: 'ab' }).ok, false);
  assert.equal(bad({ reason: 'x'.repeat(501) }).ok, false);
  assert.equal(bad({ reason: 123 }).ok, false);
  assert.equal(bad({ starts_at: '2026-11-01T00:00:00Z', ends_at: '2026-11-02T00:00:00Z' }).ok, false); // past
  assert.equal(validateWindowInput(null, now).ok, false);
  assert.equal(MAX_DURATION_MS, 7 * 86400000);
});
test('createWindow takes business from device, parameterized; cancel/list parameterized', async () => {
  const calls = [];
  const q = async (sql, params) => { calls.push({ sql, params });
    if (/FROM agent_devices/.test(sql)) return { rows: params[0] === A ? [{ business_id: B1 }] : [] };
    if (/INSERT/.test(sql)) return { rows: [{ id: 'n' }] };
    return { rows: [{ id: 'c' }] }; };
  assert.deepEqual(await createWindow(q, { agent_device_id: B2, starts_at: 's', ends_at: 'e', reason: 'r' }, 'u'), { ok: false, reason: 'device_not_found' });
  const out = await createWindow(q, { agent_device_id: A, starts_at: 's', ends_at: 'e', reason: "r'--" }, 'u');
  assert.equal(out.ok, true);
  const ins = calls.find(c => /INSERT/.test(c.sql));
  assert.equal(ins.params[0], B1); assert.equal(ins.params[4], "r'--");
  assert.equal(/r'--/.test(ins.sql), false);
  assert.equal(await cancelWindow(q, A), true);
  assert.equal((await listWindowsForDevice(q, A)).length, 1);
});

// Choke-point source guards: every creation/routing path is gated.
const here = dirname(fileURLToPath(import.meta.url));
const src = (f) => readFileSync(join(here, f), 'utf8');
test('suppression is wired into every alert creation and routing path', () => {
  assert.match(src('alertHistoryService.js'), /markAlertIfSuppressed\(query, savedAlert\.id, agent_id\)[\s\S]*routeAlert/);
  const esc = src('alertEscalationService.js');
  assert.match(esc, /markAlertIfSuppressed\(query, alertHistoryId, agent_device_id\)[\s\S]*routeAlert\(alertHistoryId\)/);
  assert.match(esc, /ah\.suppressed_by_maintenance = false/);
  assert.match(src('alertNotificationService.js'), /if \(alert\.suppressed_by_maintenance\)[\s\S]*return \{ success: true, suppressed: true \}/);
});
