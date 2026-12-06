import { test } from 'node:test';
import assert from 'node:assert/strict';
import router, {
  makeTimeEntriesHandlers,
  validateTimeEntryInput,
  TIME_ENTRIES_PERMISSION
} from './timeEntries.js';

const ID = '3f2b8c1e-5a4d-4e7a-9b1c-0d2e3f4a5b61';
const EID = '7a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const NOW = new Date('2026-12-05T20:00:00Z');
const user = { id: 'e1', firstName: 'Tech', lastName: 'Nician' };
const GOOD = { start: '2026-12-05T15:00:00Z', end: '2026-12-05T16:30:00Z', reason: 'forgot to stop the timer' };

const mkRes = () => { const r = { status(s) { r.code = s; return r; }, json(b) { r.body = b; return r; } }; return r; };

// Fake pool scripted by SQL regex; records every statement.
function mkPool({ exists = true, invoice = false, entry, overlap = false, entries = [], failOn } = {}) {
  const log = [];
  const run = async (sql, params) => {
    log.push({ sql, params });
    if (failOn && failOn.test(sql)) throw new Error('boom');
    if (/FROM service_requests/.test(sql) && /FOR UPDATE/.test(sql)) return { rows: exists ? [{ id: ID }] : [] };
    if (/FROM invoices/.test(sql)) return { rows: invoice ? [{ x: 1 }] : [] };
    if (/FROM service_request_time_entries/.test(sql) && /FOR UPDATE/.test(sql)) return { rows: entry ? [entry] : [] };
    if (/start_time </.test(sql)) return { rows: overlap ? [{ id: 'other' }] : [] };
    if (/INSERT INTO service_request_time_entries/.test(sql)) return { rows: [{ id: EID }] };
    if (/JOIN employees/.test(sql)) return { rows: entries };
    return { rows: [] };
  };
  return { log, query: run, connect: async () => ({ query: run, release() { log.released = (log.released || 0) + 1; } }) };
}
const mk = (pool, perm = true) => makeTimeEntriesHandlers(async () => pool, { now: () => NOW, canSeeReason: async () => perm });
const call = async (fn, pool, req, perm) => {
  const res = mkRes();
  await mk(pool, perm)[fn]({ params: { id: ID, entryId: EID }, user, session: { userId: 'e1' }, body: GOOD, ...req }, res);
  return res;
};
const OPEN = (extra = {}) => ({ id: EID, technician_id: 'e1', start_time: new Date('2026-12-05T10:00:00Z'), end_time: new Date('2026-12-05T11:00:00Z'), duration_minutes: 60, work_description: 'x', is_manual: false, ...extra });

test('routes guarded: GET by view permission, writes by modify permission (unauthenticated -> 401)', async () => {
  assert.equal(TIME_ENTRIES_PERMISSION, 'modify.service_request_time_entries.enable');
  for (const [m, p] of [['get', '/service-requests/:id/time-entries'], ['post', '/service-requests/:id/time-entries'],
    ['put', '/service-requests/:id/time-entries/:entryId'], ['delete', '/service-requests/:id/time-entries/:entryId']]) {
    const layer = router.stack.find(l => l.route && l.route.path === p && l.route.methods[m]);
    assert.ok(layer, `${m} ${p}`);
    assert.equal(layer.route.stack.length, 2);
    const res = mkRes();
    await layer.route.stack[0].handle({ headers: {}, session: null }, res, () => assert.fail('must not pass'));
    assert.equal(res.code, 401);
  }
});

test('validateTimeEntryInput: every rule has a clear message', () => {
  const v = (b) => validateTimeEntryInput(b, NOW);
  assert.equal(v(GOOD).ok, true);
  assert.match(v({ ...GOOD, start: 'nope' }).errors[0], /start/i);
  assert.match(v({ ...GOOD, end: undefined }).errors[0], /end/i);
  assert.match(v({ ...GOOD, start: '2026-12-05T15:00:00' }).errors[0], /start/i); // no zone designator
  assert.match(v({ ...GOOD, end: GOOD.start }).errors.join(), /after/i);
  assert.match(v({ ...GOOD, end: '2026-12-05T20:00:01Z' }).errors.join(), /future/i);
  assert.match(v({ ...GOOD, start: '2026-12-04T15:00:00Z', end: '2026-12-05T15:00:01Z' }).errors.join(), /24 hours/);
  assert.match(v({ ...GOOD, start: '2026-12-05T15:00:00Z', end: '2026-12-05T15:00:20Z' }).errors.join(), /after|minute/i);
  assert.match(v({ ...GOOD, reason: '  ab ' }).errors.join(), /reason/i);
  assert.match(v({ ...GOOD, reason: 'x'.repeat(501) }).errors.join(), /reason/i);
  assert.match(v({ ...GOOD, reason: 42 }).errors.join(), /reason/i);
  assert.equal(v({ ...GOOD, reason: '  fine  ' }).value.reason, 'fine');
  assert.equal(v({ ...GOOD, end: '2026-12-05T20:00:00Z' }).ok, true); // end == now is allowed
  assert.equal(v({ ...GOOD, start: '2026-12-04T16:30:00Z' }).ok, true); // exactly 24h
  assert.equal(v(GOOD).value.minutes, 90);
});

test('POST adds a manual entry for the acting employee, audits it, in one transaction', async () => {
  const pool = mkPool();
  const res = await call('add', pool, {});
  assert.equal(res.code, undefined);
  assert.equal(res.body.success, true);
  const sqls = pool.log.map(l => l.sql);
  assert.equal(sqls[0], 'BEGIN');
  assert.ok(/FROM service_requests/.test(sqls[1]) && /FOR UPDATE/.test(sqls[1]) && /soft_delete = false/.test(sqls[1]));
  const ins = pool.log.find(l => /INSERT INTO service_request_time_entries/.test(l.sql));
  assert.ok(/is_manual/.test(ins.sql) && /\$1/.test(ins.sql));
  assert.deepEqual(ins.params.slice(0, 2), [ID, 'e1']);
  assert.ok(ins.params.includes(90));
  assert.ok(ins.params.includes('forgot to stop the timer'));
  assert.ok(ins.params.includes('Manual time entry'));
  assert.ok(!/created_by_user_id/.test(ins.sql));
  const aud = pool.log.find(l => /INSERT INTO time_entry_audit/.test(l.sql));
  assert.equal(aud.params[2], 'add');
  assert.equal(aud.params[3], null);
  assert.equal(JSON.parse(aud.params[4]).minutes, 90);
  assert.equal(aud.params[5], 'forgot to stop the timer');
  assert.equal(aud.params[6], 'e1');
  assert.ok(sqls.includes('COMMIT'));
  assert.ok(!sqls.some(s => /UPDATE service_requests[\s\S]*status_id/.test(s)), 'status untouched');
  assert.equal(pool.log.released, 1);
});

test('POST uses a custom workDescription', async () => {
  const pool = mkPool();
  await call('add', pool, { body: { ...GOOD, workDescription: 'Replaced router' } });
  assert.ok(pool.log.find(l => /INSERT INTO service_request_time_entries/.test(l.sql)).params.includes('Replaced router'));
});

test('refusals roll back and never write: bad input 400, missing 404, invoice 409, overlap 409', async () => {
  let pool = mkPool();
  let res = await call('add', pool, { body: { ...GOOD, reason: '' } });
  assert.equal(res.code, 400);
  assert.equal(pool.log.length, 0, 'validation happens before touching the DB');
  res = await call('add', mkPool(), { params: { id: 'not-a-uuid' } });
  assert.equal(res.code, 400);

  pool = mkPool({ exists: false });
  res = await call('add', pool, {});
  assert.equal(res.code, 404);
  assert.ok(pool.log.some(l => l.sql === 'ROLLBACK'));

  pool = mkPool({ invoice: true });
  res = await call('add', pool, {});
  assert.equal(res.code, 409);
  assert.match(res.body.message, /invoice/i);
  assert.ok(!pool.log.some(l => /INSERT/.test(l.sql)));

  pool = mkPool({ overlap: true });
  res = await call('add', pool, {});
  assert.equal(res.code, 409);
  assert.match(res.body.message, /overlap/i);
  assert.ok(!pool.log.some(l => /INSERT/.test(l.sql)));
  const ov = pool.log.find(l => /start_time </.test(l.sql));
  assert.ok(/COALESCE\(end_time, NOW\(\)\)/.test(ov.sql), 'open entries count as ending now');
});

test('PUT edits times/reason, keeps the technician, audits before/after, excludes itself from overlap', async () => {
  const pool = mkPool({ entry: OPEN({ technician_id: 'someone-else' }) });
  const res = await call('edit', pool, {});
  assert.equal(res.body.success, true);
  const upd = pool.log.find(l => /UPDATE service_request_time_entries/.test(l.sql));
  assert.ok(!/technician_id/.test(upd.sql.replace(/WHERE[\s\S]*/, '')), 'technician unchanged');
  assert.ok(/is_manual = true/.test(upd.sql));
  assert.ok(upd.params.includes(90));
  const ov = pool.log.find(l => /start_time </.test(l.sql));
  assert.ok(/id <>/.test(ov.sql));
  const aud = pool.log.find(l => /INSERT INTO time_entry_audit/.test(l.sql));
  assert.equal(aud.params[2], 'edit');
  assert.equal(JSON.parse(aud.params[3]).minutes, 60);
  assert.equal(JSON.parse(aud.params[4]).minutes, 90);
});

test('PUT/DELETE: unknown entry 404, open (running) entry 400', async () => {
  for (const fn of ['edit', 'remove']) {
    let res = await call(fn, mkPool({ entry: undefined }), {});
    assert.equal(res.code, 404);
    const pool = mkPool({ entry: OPEN({ end_time: null }) });
    res = await call(fn, pool, {});
    assert.equal(res.code, 400);
    assert.match(res.body.message, /stop it first/i);
    assert.ok(!pool.log.some(l => /UPDATE service_request_time_entries|DELETE/.test(l.sql)));
  }
  assert.equal((await call('edit', mkPool(), { params: { id: ID, entryId: 'zzz' } })).code, 400);
});

test('DELETE requires a reason, removes the row, audits the before snapshot, honours invoice lock', async () => {
  let res = await call('remove', mkPool({ entry: OPEN() }), { body: {} });
  assert.equal(res.code, 400);
  const pool = mkPool({ entry: OPEN() });
  res = await call('remove', pool, { body: { reason: 'logged on wrong request' } });
  assert.equal(res.body.success, true);
  const del = pool.log.find(l => /DELETE FROM service_request_time_entries/.test(l.sql));
  assert.deepEqual(del.params, [EID, ID]);
  const aud = pool.log.find(l => /INSERT INTO time_entry_audit/.test(l.sql));
  assert.equal(aud.params[2], 'delete');
  assert.equal(JSON.parse(aud.params[3]).minutes, 60);
  assert.equal(aud.params[4], null);
  res = await call('remove', mkPool({ entry: OPEN(), invoice: true }), { body: { reason: 'abc' } });
  assert.equal(res.code, 409);
});

test('DB failure rolls back, releases, and returns a generic 500', async () => {
  const pool = mkPool({ failOn: /INSERT INTO service_request_time_entries/ });
  const res = await call('add', pool, {});
  assert.equal(res.code, 500);
  assert.ok(!JSON.stringify(res.body).includes('boom'));
  assert.ok(pool.log.some(l => l.sql === 'ROLLBACK'));
  assert.equal(pool.log.released, 1);
});

test('GET lists chronologically; reason only for callers with the modify permission', async () => {
  const rows = [{ id: 'a', start_time: new Date('2026-12-05T10:00:00Z'), end_time: new Date('2026-12-05T11:00:00Z'), duration_minutes: 60, is_manual: true, manual_reason: 'secret why', technician_name: 'Tech Nician' },
    { id: 'b', start_time: new Date('2026-12-05T12:00:00Z'), end_time: null, duration_minutes: null, is_manual: false, manual_reason: null, technician_name: 'Tech Nician' }];
  let pool = mkPool({ entries: rows });
  let res = await call('list', pool, {}, true);
  assert.equal(res.body.success, true);
  const list = res.body.data.entries;
  assert.equal(list[0].reason, 'secret why');
  assert.equal(list[0].isManual, true);
  assert.equal(list[0].start, '2026-12-05T10:00:00.000Z');
  assert.equal(list[1].end, null);
  assert.equal(list[1].minutes, null);
  assert.equal(list[0].technicianName, 'Tech Nician');
  const q = pool.log.find(l => /JOIN employees/.test(l.sql));
  assert.ok(/ORDER BY/.test(q.sql) && q.params[0] === ID);
  res = await call('list', mkPool({ entries: rows }), {}, false);
  assert.ok(!('reason' in res.body.data.entries[0]));
  assert.ok(!JSON.stringify(res.body).includes('secret why'));
});
