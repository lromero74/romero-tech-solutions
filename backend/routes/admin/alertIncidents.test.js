import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHandlers, ROUTE_TABLE } from './alertIncidents.js';
import * as realSvc from '../../services/alertIncidentService.js';

const A = '11111111-1111-4111-8111-111111111111';
const mkRes = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const pool = { query: async () => ({ rows: [] }) };
const mk = (svc = {}) => buildHandlers({ getPool: async () => pool, svc: { ...realSvc, ...svc } });
const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };

test('route table RBAC: view for reads, manage for writes, /settings before /:id', () => {
  const t = ROUTE_TABLE.map(r => [r[0], r[1], r[2]]);
  assert.deepEqual(t, [
    ['get', '/settings', 'view.alert_incidents.enable'],
    ['put', '/settings', 'manage.alert_incidents.enable'],
    ['get', '/', 'view.alert_incidents.enable'],
    ['get', '/:id', 'view.alert_incidents.enable'],
    ['post', '/:id/acknowledge', 'manage.alert_incidents.enable'],
    ['post', '/:id/resolve', 'manage.alert_incidents.enable'],
    ['put', '/:id/assign', 'manage.alert_incidents.enable'],
    ['post', '/:id/notes', 'manage.alert_incidents.enable'],
  ]);
  for (const [, , p] of ROUTE_TABLE) assert.ok(p);
});

test('list rejects bad filters without touching the DB', async () => {
  let called = false;
  const h = mk({ listIncidents: async () => { called = true; return {}; } });
  const res = mkRes(); await h.list({ query: { status: "x' OR '1'='1" } }, res);
  assert.equal(res.code, 400); assert.equal(res.body.code, 'INVALID_FILTERS'); assert.equal(called, false);
  const ok = mkRes(); await h.list({ query: { status: 'open', business_id: A } }, ok);
  assert.equal(ok.body.success, true);
});

test('id-based handlers validate ids first', async () => {
  const h = mk();
  for (const name of ['get', 'acknowledge', 'resolve', 'assign', 'addNote']) {
    const res = mkRes(); await h[name]({ params: { id: "1;DROP" }, body: {}, user: { id: A } }, res);
    assert.equal(res.code, 400, name); assert.equal(res.body.code, 'INVALID_ID');
  }
});

test('get 404 / ack 404 / resolve with invalid note 400', async () => {
  const h = mk({ getIncident: async () => null, acknowledgeIncident: async () => false });
  let res = mkRes(); await h.get({ params: { id: A } }, res); assert.equal(res.code, 404);
  res = mkRes(); await h.acknowledge({ params: { id: A }, user: { id: A } }, res); assert.equal(res.code, 404);
  res = mkRes(); await h.resolve({ params: { id: A }, body: { note: 'x'.repeat(3000) }, user: { id: A } }, res); assert.equal(res.code, 400);
});

test('assign: to_me uses the caller, bad id 400, unknown employee 400, null unassigns', async () => {
  const seen = [];
  const h = mk({ assignIncident: async (q, id, assignee) => { seen.push(assignee); return assignee === 'ghost' ? { ok: false, reason: 'assignee_not_found' } : { ok: true }; } });
  let res = mkRes(); await h.assign({ params: { id: A }, body: { to_me: true }, user: { id: A } }, res); assert.equal(res.code, 200);
  res = mkRes(); await h.assign({ params: { id: A }, body: { assigned_employee_id: null }, user: { id: A } }, res); assert.equal(res.code, 200);
  res = mkRes(); await h.assign({ params: { id: A }, body: { assigned_employee_id: 'nope' }, user: { id: A } }, res); assert.equal(res.code, 400);
  assert.deepEqual(seen, [A, null]);
  const h2 = mk({ assignIncident: async () => ({ ok: false, reason: 'assignee_not_found' }) });
  res = mkRes(); await h2.assign({ params: { id: A }, body: { assigned_employee_id: A }, user: { id: A } }, res); assert.equal(res.code, 400);
});

test('notes: 201 on success, 400 invalid, 404 missing', async () => {
  let h = mk({ addNote: async () => ({ ok: true, note: { id: 'n' } }) });
  let res = mkRes(); await h.addNote({ params: { id: A }, body: { note: 'hi' }, user: { id: A } }, res); assert.equal(res.code, 201);
  h = mk({ addNote: async () => ({ ok: false, reason: 'invalid_note', errors: ['e'] }) });
  res = mkRes(); await h.addNote({ params: { id: A }, body: {}, user: { id: A } }, res); assert.equal(res.code, 400);
  h = mk({ addNote: async () => ({ ok: false, reason: 'not_found' }) });
  res = mkRes(); await h.addNote({ params: { id: A }, body: { note: 'hi' }, user: { id: A } }, res); assert.equal(res.code, 404);
});

test('settings GET/PUT: invalid PUT 400, valid 200', async () => {
  const h = mk({ getSettings: async () => ({ enabled: false }), saveSettings: realSvc.saveSettings });
  let res = mkRes(); await h.getSettings({}, res); assert.equal(res.body.data.enabled, false);
  res = mkRes(); await h.putSettings({ body: { enabled: 'yes' } }, res); assert.equal(res.code, 400); assert.equal(res.body.code, 'INVALID_SETTINGS');
  const h2 = mk({ saveSettings: async () => ({ ok: true, value: { enabled: true } }) });
  res = mkRes(); await h2.putSettings({ body: { enabled: true, minSeverity: 'critical', dedupeHours: 24 } }, res); assert.equal(res.code, 200);
});

test('internal errors do not leak details', async () => {
  const h = mk({ getIncident: async () => { throw new Error('secret'); } });
  const res = mkRes(); await quiet(() => h.get({ params: { id: A } }, res));
  assert.equal(res.code, 500); assert.equal(JSON.stringify(res.body).includes('secret'), false);
});

test('server mounts alert-incidents with CSRF + limiter, one import', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.equal(src.match(/import adminAlertIncidentRoutes/g).length, 1);
  assert.match(src, /app\.use\('\/api\/admin\/alert-incidents', adminLimiter, adminIPWhitelist, doubleCsrfProtection, adminAlertIncidentRoutes\)/);
});
