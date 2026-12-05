import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEstimateReference } from './scheduler.js';

const UUID = '3f2b8c1e-5a4d-4e7a-9b1c-0d2e3f4a5b6c';
const user = { id: 'u-1', businessId: 'b-1' };
const fakeQ = rows => {
  const calls = [];
  const q = async (sql, params) => { calls.push({ sql, params }); return { rows }; };
  q.calls = calls;
  return q;
};

test('no serviceRequestId: reference is "now" and no query runs', async () => {
  const q = fakeQ([]);
  const r = await resolveEstimateReference(q, undefined, user);
  assert.ok(r.ref.createdAt instanceof Date);
  assert.equal(r.ref.serviceRequestId, undefined);
  assert.equal(q.calls.length, 0);
});

test('non-uuid serviceRequestId is rejected with 400 before any query', async () => {
  for (const bad of ['abc', "1' OR '1'='1", ['x'], '  ']) {
    const q = fakeQ([{ id: 'x' }]);
    const r = await resolveEstimateReference(q, bad, user);
    assert.equal(r.status, 400);
    assert.equal(q.calls.length, 0);
  }
});

test('request not owned by user/business (or soft-deleted) is 404', async () => {
  const q = fakeQ([]);
  const r = await resolveEstimateReference(q, UUID, user);
  assert.equal(r.status, 404);
  assert.deepEqual(q.calls[0].params, [UUID, 'u-1', 'b-1']);
  assert.match(q.calls[0].sql, /soft_delete = false/);
  assert.match(q.calls[0].sql, /client_id = \$2/);
  assert.match(q.calls[0].sql, /business_id = \$3/);
});

test('owned request yields {serviceRequestId} reference (as invoicing does)', async () => {
  const q = fakeQ([{ id: UUID }]);
  const r = await resolveEstimateReference(q, UUID, user);
  assert.deepEqual(r.ref, { serviceRequestId: UUID });
});
