import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import adminRouter, { buildHandlers, ROUTE_TABLE } from './admin/monthlyReports.js';
import clientRouter, { buildMonthlyHandler } from './client/monthlyReport.js';

const BIZ = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const mkRes = () => {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
};
const report = { business_name: 'Biz', period: { label: 'November 2026', start: null, end: null }, generated_at: '2026-12-01T00:00:00.000Z', headline: { status: 'green', text: 'ok' }, devices_monitored: 1, uptime: { percent: 99, is_estimate: true, label: 'x' }, patch_compliance: { percent: 100, devices_assessed: 1, label: 'y' }, alerts: { triggered: 0, resolved: 0, by_severity: { critical: { triggered: 0, resolved: 0 }, high: { triggered: 0, resolved: 0 }, warning: { triggered: 0, resolved: 0 }, medium: { triggered: 0, resolved: 0 }, low: { triggered: 0, resolved: 0 } } }, needs_attention: [], needs_attention_total: 0, what_we_did: [] };
const pool = (rows = []) => ({ query: async () => ({ rows }) });

test('client: business comes only from req.user.businessId, never from input', async () => {
  const seen = [];
  const h = buildMonthlyHandler({ getPool: async () => pool(), load: async (q, id) => { seen.push(id); return report; }, now: () => new Date('2026-12-06T00:00:00Z') });
  const res = mkRes();
  await h({ user: { businessId: BIZ }, query: { businessId: OTHER }, params: { businessId: OTHER }, body: { businessId: OTHER } }, res);
  assert.deepEqual(seen, [BIZ]);
  assert.equal(res.body.success, true);
});

test('client: no business context -> 403 and no DB access', async () => {
  const h = buildMonthlyHandler({ getPool: async () => { throw new Error('no db'); }, load: async () => { throw new Error('no'); } });
  for (const user of [undefined, {}, { businessId: null }]) {
    const res = mkRes(); await h({ user }, res); assert.equal(res.statusCode, 403);
  }
});

test('client router: single GET / behind auth + client context; source never reads request input', () => {
  const layers = clientRouter.stack.filter((l) => l.route);
  assert.deepEqual(layers.map((l) => l.route.path), ['/']);
  assert.equal(layers[0].route.stack.length, 3);
  const src = readFileSync(fileURLToPath(new URL('./client/monthlyReport.js', import.meta.url)), 'utf8')
    .split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  assert.ok(!/req\.(query|params|body)/.test(src));
});

test('admin: permissions per route and every route is behind auth + permission', () => {
  const perms = Object.fromEntries(ROUTE_TABLE.map(([m, p, perm]) => [`${m} ${p}`, perm]));
  assert.equal(perms['get /'], 'view.fleet_reports.enable');
  assert.equal(perms['get /:businessId/preview'], 'view.fleet_reports.enable');
  assert.equal(perms['post /:businessId/test'], 'manage.monthly_reports.enable');
  assert.equal(perms['put /:businessId/settings'], 'manage.monthly_reports.enable');
  assert.equal(adminRouter.stack.filter((l) => l.route).length, ROUTE_TABLE.length);
  for (const l of adminRouter.stack.filter((x) => x.route)) assert.equal(l.route.stack.length, 3);
});

test('admin: test send goes ONLY to the staff user own email, ignoring body/query', async () => {
  const sent = [];
  const h = buildHandlers({ getPool: async () => pool(), load: async () => report, sender: async (m) => { sent.push(m.to); } });
  const res = mkRes();
  await h.sendTest({ params: { businessId: BIZ }, user: { email: 'staff@example.com' }, body: { to: 'victim@example.com', email: 'victim@example.com' }, query: { to: 'victim@example.com' } }, res);
  assert.deepEqual(sent, ['staff@example.com']);
  assert.equal(res.body.success, true);
});

test('admin: test send rejects bad business id and staff without a valid email', async () => {
  const h = buildHandlers({ getPool: async () => pool(), load: async () => report, sender: async () => assert.fail('no send') });
  let res = mkRes();
  await h.sendTest({ params: { businessId: 'x; DROP TABLE' }, user: { email: 'staff@example.com' } }, res);
  assert.equal(res.statusCode, 400);
  res = mkRes();
  await h.sendTest({ params: { businessId: BIZ }, user: { email: 'bad' } }, res);
  assert.equal(res.statusCode, 400);
});

test('admin: toggle validates boolean and uuid, updates via parameterised SQL', async () => {
  const calls = [];
  const h = buildHandlers({ getPool: async () => ({ query: async (s, p) => { calls.push(p); return { rows: [{ id: BIZ, business_name: 'B', monthly_report_enabled: true }] }; } }) });
  for (const enabled of ['true', 1, null, undefined]) {
    const res = mkRes(); await h.setEnabled({ params: { businessId: BIZ }, body: { enabled } }, res); assert.equal(res.statusCode, 400);
  }
  let res = mkRes(); await h.setEnabled({ params: { businessId: 'nope' }, body: { enabled: true } }, res); assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
  res = mkRes(); await h.setEnabled({ params: { businessId: BIZ }, body: { enabled: true } }, res);
  assert.deepEqual(calls[0], [BIZ, true]);
  assert.equal(res.body.data.monthly_report_enabled, true);
});

test('admin: preview returns sandboxed HTML (escaped) or json', async () => {
  const evil = { ...report, business_name: '<img src=x onerror=alert(1)>' };
  const h = buildHandlers({ getPool: async () => pool(), load: async () => evil });
  let res = mkRes();
  await h.preview({ params: { businessId: BIZ }, query: {} }, res);
  assert.match(res.headers['Content-Type'], /text\/html/);
  assert.match(res.headers['Content-Security-Policy'], /sandbox/);
  assert.ok(!res.body.includes('<img src=x'));
  res = mkRes();
  await h.preview({ params: { businessId: BIZ }, query: { format: 'json' } }, res);
  assert.equal(typeof res.body.data.html, 'string');
});

test('server.js mounts both routers before the broad mounts; scheduler started', () => {
  const src = readFileSync(fileURLToPath(new URL('../server.js', import.meta.url)), 'utf8');
  assert.match(src, /app\.use\('\/api\/admin\/monthly-reports', adminLimiter, adminIPWhitelist, doubleCsrfProtection, adminMonthlyReportRoutes\)/);
  assert.match(src, /app\.use\('\/api\/client\/fleet-reports\/monthly', generalLimiter, methodBasedCsrfProtection, clientMonthlyReportRoutes\)/);
  assert.ok(src.indexOf("'/api/admin/monthly-reports'") < src.indexOf("app.use('/api/admin', adminLimiter"));
  assert.ok(src.indexOf("'/api/client/fleet-reports/monthly'") < src.indexOf("app.use('/api/client', generalLimiter"));
  assert.match(src, /startMonthlyReportScheduler\(getPool\)/);
});

test('migration 097: default-off column, unique month log, permission', () => {
  const sql = readFileSync(fileURLToPath(new URL('../migrations/097_monthly_reports.sql', import.meta.url)), 'utf8');
  assert.match(sql, /monthly_report_enabled BOOLEAN NOT NULL DEFAULT false/);
  assert.match(sql, /UNIQUE \(business_id, period_start\)/);
  assert.match(sql, /manage\.monthly_reports\.enable/);
  assert.match(sql, /IF NOT EXISTS/);
});
