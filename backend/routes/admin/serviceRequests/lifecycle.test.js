import { test } from 'node:test';
import assert from 'node:assert/strict';
import lifecycleRouter, { detailsRoutes, rescheduleRoutes } from './lifecycle.js';

// Guards the serviceRequests.js → serviceRequests/lifecycle.js split.
// Three routers preserve registration order around the presets/uploads mounts.
function routeList(router) {
  return router.stack
    .filter(layer => layer.route)
    .map(layer => `${Object.keys(layer.route.methods).filter(m => m !== '_all')[0].toUpperCase()} ${layer.route.path}`)
    .sort();
}

test('lifecycle router exposes detail and status-transition endpoints', () => {
  assert.deepEqual(routeList(lifecycleRouter), [
    'DELETE /service-requests/:id',
    'GET /service-requests/:id',
    'POST /service-requests',
    'POST /service-requests/:id/uncancel',
    'PUT /service-requests/:id/acknowledge',
    'PUT /service-requests/:id/assign',
    'PUT /service-requests/:id/close',
    'PUT /service-requests/:id/status',
    'PUT /service-requests/:id/time-entry'
  ]);
});

test('details router exposes the details patch', () => {
  assert.deepEqual(routeList(detailsRoutes), [
    'PATCH /service-requests/:id/details'
  ]);
});

test('reschedule router exposes the reschedule patch', () => {
  assert.deepEqual(routeList(rescheduleRoutes), [
    'PATCH /service-requests/:id/reschedule'
  ]);
});

// ---- close guard (completing without Start/Stop when time was recorded manually) ----
import { checkCloseAllowed, CLOSE_NEEDS_TIME_MESSAGE } from './lifecycle.js';

const guardPool = ({ status, closedEntries = 0 }) => async (sql) => {
  if (/FROM service_requests/.test(sql)) return { rows: status === null ? [] : [{ status }] };
  if (/FROM service_request_time_entries/.test(sql)) return { rows: [{ has_time: closedEntries > 0 }] };
  throw new Error(`unexpected sql ${sql}`);
};

test('close guard: Started/In Progress/Paused unchanged (no time lookup needed)', async () => {
  for (const status of ['Started', 'In Progress', 'Paused']) {
    assert.deepEqual(await checkCloseAllowed(guardPool({ status }), 'id'), { ok: true });
  }
});

test('close guard: Acknowledged needs a closed time entry', async () => {
  const bad = await checkCloseAllowed(guardPool({ status: 'Acknowledged', closedEntries: 0 }), 'id');
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 400);
  assert.equal(bad.message, CLOSE_NEEDS_TIME_MESSAGE);
  assert.deepEqual(await checkCloseAllowed(guardPool({ status: 'Acknowledged', closedEntries: 1 }), 'id'), { ok: true });
});

test('close guard: Submitted follows the same recorded-time rule', async () => {
  assert.equal((await checkCloseAllowed(guardPool({ status: 'Submitted' }), 'id')).code, 400);
  assert.equal((await checkCloseAllowed(guardPool({ status: 'Submitted', closedEntries: 2 }), 'id')).ok, true);
});

test('close guard: already Closed/Cancelled -> 409', async () => {
  for (const status of ['Closed', 'Cancelled']) {
    const r = await checkCloseAllowed(guardPool({ status, closedEntries: 3 }), 'id');
    assert.equal(r.code, 409);
  }
});

test('close guard: unknown request passes through (the UPDATE returns the 404)', async () => {
  assert.deepEqual(await checkCloseAllowed(guardPool({ status: null }), 'id'), { ok: true });
});
