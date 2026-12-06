import { test } from 'node:test';
import assert from 'node:assert/strict';
import lifecycleRouter, {
  validateCreateServiceRequestBody,
  verifyClientLocationTenancy
} from './lifecycle.js';

const U = n => `3f2b8c1e-5a4d-4e7a-9b1c-0d2e3f4a5b6${n}`;
const valid = () => ({
  title: 'Printer down', description: 'Cannot print',
  business_id: U(1), client_id: U(2), service_location_id: U(3)
});

test('POST /service-requests is guarded by add.service_requests.enable (unauthenticated -> 401)', async () => {
  const layer = lifecycleRouter.stack.find(l => l.route && l.route.path === '/service-requests' && l.route.methods.post);
  assert.ok(layer, 'POST route exists');
  assert.equal(layer.route.stack.length, 2, 'permission middleware + handler');
  let status; let body;
  const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
  await layer.route.stack[0].handle({ headers: {}, session: null }, res, () => assert.fail('must not pass'));
  assert.equal(status, 401);
  assert.equal(body.success, false);
});

test('valid minimal body passes and is normalised', () => {
  const r = validateCreateServiceRequestBody({ ...valid(), title: '  Printer down  ' });
  assert.equal(r.error, undefined);
  assert.equal(r.value.title, 'Printer down');
  assert.equal(r.value.requestedDuration, null);
  assert.equal(r.value.requestedDatetime, null);
});

test('title is required, 1..200 chars, string only', () => {
  for (const title of [undefined, '', '   ', 'x'.repeat(201), 5, { a: 1 }]) {
    assert.ok(validateCreateServiceRequestBody({ ...valid(), title }).error, `title ${JSON.stringify(title)}`);
  }
  assert.equal(validateCreateServiceRequestBody({ ...valid(), title: 'x'.repeat(200) }).error, undefined);
});

test('description is capped at 5000 chars', () => {
  assert.ok(validateCreateServiceRequestBody({ ...valid(), description: 'x'.repeat(5001) }).error);
  assert.ok(validateCreateServiceRequestBody({ ...valid(), description: 5 }).error);
  assert.equal(validateCreateServiceRequestBody({ ...valid(), description: 'x'.repeat(5000) }).error, undefined);
});

test('ids must be UUIDs (injection strings rejected)', () => {
  for (const k of ['business_id', 'client_id', 'service_location_id', 'urgency_level_id', 'priority_level_id', 'service_type_id']) {
    assert.ok(validateCreateServiceRequestBody({ ...valid(), [k]: "x'; DROP TABLE users;--" }).error, k);
  }
  for (const k of ['business_id', 'client_id', 'service_location_id']) {
    const b = valid(); delete b[k];
    assert.ok(validateCreateServiceRequestBody(b).error, `${k} required`);
  }
});

test('duration: integer 1..1440 or null', () => {
  for (const d of [0, -5, 1441, 1.5, 'abc', {}]) {
    assert.ok(validateCreateServiceRequestBody({ ...valid(), requested_duration_minutes: d }).error, String(d));
  }
  assert.equal(validateCreateServiceRequestBody({ ...valid(), requested_duration_minutes: 90 }).value.requestedDuration, 90);
  assert.equal(validateCreateServiceRequestBody({ ...valid(), requested_duration_minutes: '45' }).value.requestedDuration, 45);
  assert.equal(validateCreateServiceRequestBody({ ...valid(), requested_duration_minutes: null }).value.requestedDuration, null);
});

test('requested_datetime: valid ISO, not in the past', () => {
  assert.ok(validateCreateServiceRequestBody({ ...valid(), requested_datetime: 'garbage' }).error);
  assert.ok(validateCreateServiceRequestBody({ ...valid(), requested_datetime: '2020-01-01T00:00:00Z' }).error);
  const future = new Date(Date.now() + 86400000).toISOString();
  assert.equal(validateCreateServiceRequestBody({ ...valid(), requested_datetime: future }).value.requestedDatetime, future);
});

test('contact fields validated', () => {
  assert.ok(validateCreateServiceRequestBody({ ...valid(), primary_contact_email: 'nope' }).error);
  assert.ok(validateCreateServiceRequestBody({ ...valid(), primary_contact_name: 'x'.repeat(201) }).error);
  assert.ok(validateCreateServiceRequestBody({ ...valid(), primary_contact_phone: 'x'.repeat(41) }).error);
  assert.equal(validateCreateServiceRequestBody({ ...valid(), primary_contact_email: 'a@b.co' }).error, undefined);
});

const qWith = (clientRows, locRows) => {
  const calls = [];
  const q = async (sql, params) => { calls.push({ sql, params }); return { rows: /FROM users/.test(sql) ? clientRows : locRows }; };
  q.calls = calls;
  return q;
};

test('client must be an active, non-deleted client of the business', async () => {
  const q = qWith([], [{ id: 'l' }]);
  const r = await verifyClientLocationTenancy(q, { businessId: U(1), clientId: U(2), serviceLocationId: U(3) });
  assert.equal(r.status, 400);
  assert.match(r.message, /client/i);
  const sql = q.calls[0].sql;
  assert.match(sql, /role = 'client'/);
  assert.match(sql, /is_active = true/);
  assert.match(sql, /soft_delete/);
  assert.match(sql, /business_id = \$2/);
  assert.deepEqual(q.calls[0].params, [U(2), U(1)]);
});

test('location must belong to the same business', async () => {
  const q = qWith([{ id: 'c' }], []);
  const r = await verifyClientLocationTenancy(q, { businessId: U(1), clientId: U(2), serviceLocationId: U(3) });
  assert.equal(r.status, 400);
  assert.match(r.message, /location/i);
  const call = q.calls.find(c => /FROM service_locations/.test(c.sql));
  assert.match(call.sql, /business_id = \$2/);
  assert.deepEqual(call.params, [U(3), U(1)]);
});

test('matching client + location passes', async () => {
  const q = qWith([{ id: 'c' }], [{ id: 'l' }]);
  assert.deepEqual(await verifyClientLocationTenancy(q, { businessId: U(1), clientId: U(2), serviceLocationId: U(3) }), { ok: true });
});

// Regression (v1.114.0 prod): service_requests.urgency_level_id is NOT NULL, the employee form
// sends no urgency, and the route had no default for it -> every create returned 500.
test('resolveCreateDefaults fills BOTH urgency (Normal) and priority (Medium) when omitted', async () => {
  const { resolveCreateDefaults } = await import('./lifecycle.js');
  const calls = [];
  const q = async (sql) => {
    calls.push(sql);
    if (/urgency_levels/.test(sql)) return { rows: [{ id: 'urg-normal' }] };
    if (/priority_levels/.test(sql)) return { rows: [{ id: 'pri-medium' }] };
    return { rows: [] };
  };
  const r = await resolveCreateDefaults(q, { urgencyLevelId: null, priorityLevelId: null });
  assert.deepEqual(r, { urgencyLevelId: 'urg-normal', priorityLevelId: 'pri-medium' });
  assert.ok(calls.some(s => /name = 'Normal'/.test(s)) && calls.some(s => /name = 'Medium'/.test(s)));
});

test('resolveCreateDefaults keeps caller-supplied ids after confirming they exist and are active', async () => {
  const { resolveCreateDefaults } = await import('./lifecycle.js');
  const seen = [];
  const r = await resolveCreateDefaults(async (sql, params) => { seen.push(params); return { rows: [{ id: params[0] }] }; }, { urgencyLevelId: 'u1', priorityLevelId: 'p1' });
  assert.deepEqual(r, { urgencyLevelId: 'u1', priorityLevelId: 'p1' });
  assert.deepEqual(seen, [['u1'], ['p1']]);
});

test('resolveCreateDefaults reports a missing default level instead of returning null', async () => {
  const { resolveCreateDefaults } = await import('./lifecycle.js');
  const r = await resolveCreateDefaults(async () => ({ rows: [] }), { urgencyLevelId: null, priorityLevelId: 'p1' });
  assert.match(r.error, /urgency/i);
});

// Supplied ids must exist: a bad id is a client error (400), not a foreign-key 500.
test('resolveCreateDefaults rejects an unknown supplied urgency id with status 400', async () => {
  const { resolveCreateDefaults } = await import('./lifecycle.js');
  const q = async (sql) => (/urgency_levels/.test(sql) ? { rows: [] } : { rows: [{ id: 'x' }] });
  const r = await resolveCreateDefaults(q, { urgencyLevelId: '3f2b8c1e-5a4d-4e7a-9b1c-0d2e3f4a5b61', priorityLevelId: null });
  assert.equal(r.status, 400);
  assert.match(r.error, /urgency/i);
});

test('resolveCreateDefaults rejects an unknown supplied priority id with status 400', async () => {
  const { resolveCreateDefaults } = await import('./lifecycle.js');
  const q = async (sql) => (/priority_levels/.test(sql) ? { rows: [] } : { rows: [{ id: 'x' }] });
  const r = await resolveCreateDefaults(q, { urgencyLevelId: null, priorityLevelId: '3f2b8c1e-5a4d-4e7a-9b1c-0d2e3f4a5b62' });
  assert.equal(r.status, 400);
  assert.match(r.error, /priority/i);
});
