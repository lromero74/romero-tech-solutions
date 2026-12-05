import { test } from 'node:test';
import assert from 'node:assert/strict';
import router from './systemSettings.js';

const routes = () => router.stack
  .filter(l => l.route)
  .map(l => ({
    method: Object.keys(l.route.methods)[0].toUpperCase(),
    path: l.route.path,
    handlers: l.route.stack.length
  }));

test('first_engagement_offer routes are registered before the generic :key routes', () => {
  const list = routes();
  const idx = (m, p) => list.findIndex(r => r.method === m && r.path === p);
  assert.ok(idx('GET', '/system-settings/first_engagement_offer') >= 0);
  assert.ok(idx('PUT', '/system-settings/first_engagement_offer') >= 0);
  assert.ok(idx('GET', '/system-settings/first_engagement_offer') < idx('GET', '/system-settings/:key'));
  assert.ok(idx('PUT', '/system-settings/first_engagement_offer') < idx('PUT', '/system-settings/:key'));
});

test('PUT first_engagement_offer is permission-gated like the generic PUT (middleware + handler)', () => {
  const list = routes();
  const specific = list.find(r => r.method === 'PUT' && r.path === '/system-settings/first_engagement_offer');
  const generic = list.find(r => r.method === 'PUT' && r.path === '/system-settings/:key');
  assert.equal(specific.handlers, 2);
  assert.equal(generic.handlers, 2);
});

test('PUT first_engagement_offer rejects invalid bodies with 400 before any DB access', async () => {
  const layer = router.stack.find(l => l.route && l.route.path === '/system-settings/first_engagement_offer'
    && l.route.methods.put);
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  const bodies = [
    undefined,
    { value: { enabled: true, firstHourPrice: -1, laterHoursAtBaseRate: true } },
    { value: { enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true, extra: 1 } },
    { value: { enabled: 'true', firstHourPrice: 50, laterHoursAtBaseRate: true } },
    { value: { enabled: true, firstHourPrice: '50', laterHoursAtBaseRate: true } },
    { value: { enabled: true, firstHourPrice: 10001, laterHoursAtBaseRate: true } }
  ];
  for (const body of bodies) {
    let status; let payload;
    const res = { status(c) { status = c; return this; }, json(p) { payload = p; return this; } };
    await handler({ body }, res);
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(payload.success, false);
    assert.ok(payload.errors.length > 0);
  }
});
