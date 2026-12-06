import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { default: adminRouter, buildHandlers, ROUTE_TABLE } = await import('./admin/fleetReports.js');
const { default: clientRouter, buildMyFleetHandler } = await import('./client/fleetReports.js');

const mkRes = () => ({
  statusCode: 200, body: null, headers: {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; },
  setHeader(k, v) { this.headers[k] = v; }, send(b) { this.body = b; return this; }
});
const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };
const BIZ = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const emptyReport = { generated_at: 'x', period: {}, businesses: [] };

test('admin: every route is auth + exact RBAC key + handler', () => {
  assert.deepEqual(ROUTE_TABLE.map(([m, p, k]) => `${m} ${p} ${k}`),
    ['get / view.fleet_reports.enable', 'get /export.csv view.fleet_reports.enable']);
  for (const [m, p] of ROUTE_TABLE) {
    const layer = adminRouter.stack.find((l) => l.route && l.route.path === p && l.route.methods[m]);
    assert.ok(layer, `${m} ${p} mounted`);
    assert.equal(layer.route.stack.length, 3);
  }
});

test('admin: permission middleware denies when the role lacks the key', async () => {
  const { permissionService } = await import('../services/permissionService.js');
  const { requirePermission } = await import('../middleware/permissionMiddleware.js');
  const orig = { c: permissionService.checkPermission, r: permissionService.getUserRoles, l: permissionService.logPermissionAttempt };
  const asked = [];
  permissionService.checkPermission = async (id, key) => { asked.push(key); return false; };
  permissionService.getUserRoles = async () => [];
  permissionService.logPermissionAttempt = async () => {};
  try {
    const res = mkRes(); let nexted = false;
    await quiet(() => requirePermission('view.fleet_reports.enable')({ session: { userId: 'e1' }, params: {}, headers: {}, ip: '1.1.1.1', method: 'GET', originalUrl: '/x' }, res, () => { nexted = true; }));
    assert.equal(res.statusCode, 403);
    assert.equal(nexted, false);
    assert.deepEqual(asked, ['view.fleet_reports.enable']);
  } finally { permissionService.checkPermission = orig.c; permissionService.getUserRoles = orig.r; permissionService.logPermissionAttempt = orig.l; }
});

test('admin: businessId filter validated, days clamped, CSV headers set', async () => {
  const seen = [];
  const h = buildHandlers({ getPool: async () => ({ query: async () => ({ rows: [] }) }), report: async (q, o) => { seen.push(o); return emptyReport; } });
  let res = mkRes();
  await h.list({ query: { businessId: 'nope' } }, res);
  assert.equal(res.statusCode, 400);
  res = mkRes();
  await h.list({ query: { businessId: BIZ, days: '9999' } }, res);
  assert.equal(res.body.success, true);
  assert.deepEqual(seen[0], { businessId: BIZ, days: 90 });
  res = mkRes();
  await h.list({ query: {} }, res);
  assert.equal(seen[1].businessId, null, 'no filter = all businesses');
  res = mkRes();
  await h.exportCsv({ query: {} }, res);
  assert.match(res.headers['Content-Type'], /text\/csv/);
  assert.match(res.headers['Content-Disposition'], /attachment/);
  assert.ok(res.body.startsWith('business,device'));
});

test('admin: service failure yields a generic 500 (no leak)', async () => {
  const h = buildHandlers({ getPool: async () => ({ query: async () => ({}) }), report: async () => { throw new Error('secret sql detail'); } });
  const res = mkRes();
  await quiet(() => h.list({ query: {} }, res));
  assert.equal(res.statusCode, 500);
  assert.ok(!JSON.stringify(res.body).includes('secret'));
});

test('client: business comes only from req.user.businessId, never from request input', async () => {
  const seen = [];
  const handler = buildMyFleetHandler({ getPool: async () => ({ query: async () => ({ rows: [] }) }), report: async (q, o) => { seen.push(o); return emptyReport; } });
  const res = mkRes();
  await handler({ user: { businessId: BIZ }, query: { businessId: OTHER, business_id: OTHER, days: '90' }, params: { businessId: OTHER }, body: { businessId: OTHER } }, res);
  assert.equal(res.body.success, true);
  assert.deepEqual(seen, [{ businessId: BIZ, days: 30 }]);
});

test('client: no business context -> 403 and no query', async () => {
  const handler = buildMyFleetHandler({ getPool: async () => { throw new Error('must not touch db'); }, report: async () => { throw new Error('no'); } });
  for (const user of [undefined, {}, { businessId: null }]) {
    const res = mkRes();
    await handler({ user, query: { businessId: OTHER } }, res);
    assert.equal(res.statusCode, 403);
  }
});

test('client router: GET / behind authMiddleware + clientContextMiddleware; no param routes', () => {
  const layers = clientRouter.stack.filter((l) => l.route);
  assert.deepEqual(layers.map((l) => l.route.path), ['/']);
  assert.equal(layers[0].route.stack.length, 3, 'auth + client context + handler');
  assert.deepEqual(Object.keys(layers[0].route.methods), ['get']);
});

test('client route source never reads request input for the business', () => {
  const src = readFileSync(fileURLToPath(new URL('./client/fleetReports.js', import.meta.url)), 'utf8')
    .split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  assert.ok(!/req\.(query|params|body)/.test(src));
});

test('server.js mounts both routers with the expected middleware', () => {
  const src = readFileSync(fileURLToPath(new URL('../server.js', import.meta.url)), 'utf8');
  assert.match(src, /app\.use\('\/api\/admin\/fleet-reports', adminLimiter, adminIPWhitelist, doubleCsrfProtection, adminFleetReportRoutes\)/);
  assert.match(src, /app\.use\('\/api\/client\/fleet-reports', generalLimiter, methodBasedCsrfProtection, clientFleetReportRoutes\)/);
  assert.ok(src.indexOf("'/api/admin/fleet-reports'") < src.indexOf("app.use('/api/admin', adminLimiter"), 'before the aggregate admin mount');
  assert.ok(src.indexOf("'/api/client/fleet-reports'") < src.indexOf("app.use('/api/client', generalLimiter"), 'before the broad client mount');
});

test('migration 093 grants the key to executive and admin idempotently', () => {
  const sql = readFileSync(fileURLToPath(new URL('../migrations/093_fleet_reports_permissions.sql', import.meta.url)), 'utf8');
  assert.match(sql, /INSERT INTO permissions[\s\S]*view\.fleet_reports\.enable[\s\S]*ON CONFLICT \(permission_key\) DO NOTHING/);
  assert.match(sql, /name = 'admin'/);
  assert.match(sql, /name = 'executive'/);
  assert.equal((sql.match(/ON CONFLICT \(role_id, permission_id\)/g) || []).length, 2);
});
