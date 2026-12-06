import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHandlers, ROUTE_TABLE } from './maintenanceWindows.js';
import * as realSvc from '../../services/maintenanceWindowService.js';

const A = '11111111-1111-4111-8111-111111111111';
const mkRes = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const pool = { query: async () => ({ rows: [] }) };
const base = () => ({ getPool: async () => pool, svc: { ...realSvc } });

test('route table RBAC', () => {
  assert.deepEqual(ROUTE_TABLE.map(r => [r[0], r[1], r[2]]), [
    ['get', '/', 'view.maintenance_windows.enable'],
    ['post', '/', 'manage.maintenance_windows.enable'],
    ['post', '/:id/cancel', 'manage.maintenance_windows.enable'],
  ]);
});
test('create rejects invalid input with 400 and no DB write', async () => {
  let called = false;
  const h = buildHandlers({ ...base(), svc: { ...realSvc, createWindow: async () => { called = true; } } });
  const res = mkRes();
  await h.create({ body: { agent_device_id: "1' OR '1'='1", reason: 'x' }, user: { id: 'u' } }, res);
  assert.equal(res.code, 400); assert.equal(res.body.code, 'INVALID_WINDOW'); assert.equal(called, false);
});
test('create ok -> 201; unknown device -> 404', async () => {
  const future = (h) => new Date(Date.now() + h * 3600000).toISOString();
  const body = { agent_device_id: A, starts_at: future(1), ends_at: future(3), reason: 'Patching' };
  let h = buildHandlers({ ...base(), svc: { ...realSvc, createWindow: async () => ({ ok: true, window: { id: 'n' } }) } });
  let res = mkRes(); await h.create({ body, user: { id: 'u' } }, res);
  assert.equal(res.code, 201);
  h = buildHandlers({ ...base(), svc: { ...realSvc, createWindow: async () => ({ ok: false, reason: 'device_not_found' }) } });
  res = mkRes(); await h.create({ body, user: { id: 'u' } }, res);
  assert.equal(res.code, 404);
});
test('list and cancel validate ids; cancel 404 when nothing cancelled', async () => {
  const h = buildHandlers({ ...base(), svc: { ...realSvc, cancelWindow: async () => false, listWindowsForDevice: async () => [] } });
  let res = mkRes(); await h.list({ query: { agent_device_id: 'bad' } }, res); assert.equal(res.code, 400);
  res = mkRes(); await h.list({ query: { agent_device_id: A } }, res); assert.equal(res.body.success, true);
  res = mkRes(); await h.cancel({ params: { id: 'bad' } }, res); assert.equal(res.code, 400);
  res = mkRes(); await h.cancel({ params: { id: A } }, res); assert.equal(res.code, 404);
});
test('internal errors do not leak details', async () => {
  const h = buildHandlers({ ...base(), svc: { ...realSvc, listWindowsForDevice: async () => { throw new Error('secret'); } } });
  const orig = console.error; console.error = () => {};
  const res = mkRes(); try { await h.list({ query: { agent_device_id: A } }, res); } finally { console.error = orig; }
  assert.equal(res.code, 500); assert.equal(JSON.stringify(res.body).includes('secret'), false);
});
