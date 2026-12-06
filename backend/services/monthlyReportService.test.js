import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonthlyReport, renderReportHtml, renderReportText, pacificMonthPeriod, previousMonthPeriod, pacificYmd,
  loadMonthlyReport, fetchPeriodActivity, SQL
} from './monthlyReportService.js';
import {
  runMonthlyCheck, claimMonth, fetchRecipients, processBusinessMonth, SQL as DSQL
} from './monthlyReportDelivery.js';

const XSS = '<script>alert(1)</script>"\'&';
const dev = (o = {}) => ({
  device_name: 'PC-1', hostname: 'pc1', health: { status: 'green', reasons: [] }, ...o
});
const fleet = (devices, summary = {}) => ({
  businesses: [{
    business_id: 'b1', business_name: 'Biz',
    summary: {
      health: { green: devices.filter((d) => d.health.status === 'green').length, amber: devices.filter((d) => d.health.status === 'amber').length, red: devices.filter((d) => d.health.status === 'red').length },
      uptime: { percent: 99.5, estimate: true }, patch_compliance: { percent_no_pending_patches: 50, devices_assessed: 2 }, ...summary
    },
    devices
  }]
});
const OPTS = { businessName: 'Biz', periodStart: new Date('2026-11-01T07:00:00Z'), periodEnd: new Date('2026-12-01T08:00:00Z'), periodLabel: 'November 2026' };

test('headline: none / green / amber / red', () => {
  assert.equal(buildMonthlyReport({ businesses: [] }, OPTS).headline.status, 'none');
  assert.equal(buildMonthlyReport(fleet([dev()]), OPTS).headline.status, 'green');
  assert.equal(buildMonthlyReport(fleet([dev(), dev({ health: { status: 'amber', reasons: [{ code: 'disk_warning', message: 'Disk is 90% full' }] } })]), OPTS).headline.status, 'amber');
  assert.equal(buildMonthlyReport(fleet([dev({ health: { status: 'red', reasons: [] } }), dev({ health: { status: 'amber', reasons: [] } })]), OPTS).headline.status, 'red');
});

test('report math: devices, uptime labelled estimate, patch compliance, attention sorted red first', () => {
  const r = buildMonthlyReport(fleet([
    dev({ device_name: 'A', health: { status: 'amber', reasons: [{ code: 'patches_pending', message: '2 update(s) pending' }] } }),
    dev({ device_name: 'B', health: { status: 'red', reasons: [{ code: 'disk_critical', message: 'Disk is 97% full' }, { code: 'weird_new_code', message: 'x' }] } }),
    dev({ device_name: 'C' })
  ]), OPTS);
  assert.equal(r.devices_monitored, 3);
  assert.equal(r.uptime.percent, 99.5);
  assert.equal(r.uptime.is_estimate, true);
  assert.match(r.uptime.label, /Estimated/);
  assert.equal(r.patch_compliance.percent, 50);
  assert.deepEqual(r.needs_attention.map((d) => d.name), ['B', 'A']);
  assert.equal(r.needs_attention_total, 2);
  assert.match(r.needs_attention[0].recommended_actions[0], /disk space/);
  assert.ok(r.needs_attention[0].recommended_actions.includes('Contact us and we will take a look.'), 'unknown code gets default action');
});

test('alerts come from period rows (triggered/resolved), unknown severities ignored', () => {
  const r = buildMonthlyReport(fleet([dev()]), {
    ...OPTS,
    alerts: [{ severity: 'critical', triggered: 3, resolved: 2 }, { severity: 'low', triggered: 10, resolved: 10 }, { severity: 'bogus', triggered: 99, resolved: 99 }]
  });
  assert.equal(r.alerts.triggered, 13);
  assert.equal(r.alerts.resolved, 12);
  assert.deepEqual(r.alerts.by_severity.critical, { triggered: 3, resolved: 2 });
  assert.match(r.what_we_did[0], /Resolved 12 monitoring alerts/);
});

test('what_we_did only contains real, non-zero data', () => {
  assert.deepEqual(buildMonthlyReport(fleet([dev()]), OPTS).what_we_did, []);
  const r = buildMonthlyReport(fleet([dev()]), { ...OPTS, resolvedAlertsCount: 1, completedRequestsCount: 2, openedTicketsCount: 1 });
  assert.equal(r.what_we_did.length, 3);
  assert.match(r.what_we_did[0], /Resolved 1 monitoring alert\b/);
});

test('HTML escapes ALL dynamic values (business, device, reasons, actions, label)', () => {
  const r = buildMonthlyReport(fleet([dev({ device_name: XSS, health: { status: 'red', reasons: [{ code: 'x', message: XSS }] } })]), { ...OPTS, businessName: XSS, periodLabel: XSS });
  const html = renderReportHtml(r);
  assert.ok(!html.includes('<script>'), 'no raw script tag');
  assert.ok(!html.includes('alert(1)</script>'));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;&#39;&amp;/);
  assert.ok(!/<(img|link|script)\b[^>]*(src|href)=/i.test(html), 'no external assets');
  assert.match(html, /Estimated|Uptime \(estimate\)/);
  const text = renderReportText(r);
  assert.match(text, /Monthly IT health report/);
});

test('HTML of a clean report has stats and the no-alerts line', () => {
  const html = renderReportHtml(buildMonthlyReport(fleet([dev()]), OPTS));
  assert.match(html, /No alerts were raised/);
  assert.match(html, /99\.5%/);
  assert.ok(!html.includes('What we did for you'));
});

test('Pacific month boundaries across DST', () => {
  const mar = pacificMonthPeriod(2026, 3); // PST -> PDT inside the month (Mar 8)
  assert.equal(mar.start.toISOString(), '2026-03-01T08:00:00.000Z');
  assert.equal(mar.end.toISOString(), '2026-04-01T07:00:00.000Z');
  assert.equal(mar.endDate, '2026-03-31');
  const nov = pacificMonthPeriod(2026, 11); // PDT -> PST inside the month (Nov 1 is the changeover Sunday)
  assert.equal(nov.start.toISOString(), '2026-11-01T07:00:00.000Z');
  assert.equal(nov.end.toISOString(), '2026-12-01T08:00:00.000Z');
  assert.equal(pacificMonthPeriod(2028, 2).endDate, '2028-02-29');
});

test('previousMonthPeriod uses the Pacific date, not UTC (Dec 1 03:00Z is still Nov 30 in Pacific)', () => {
  assert.equal(pacificYmd(new Date('2026-12-01T03:00:00Z')).day, 30);
  assert.equal(previousMonthPeriod(new Date('2026-12-01T03:00:00Z')).startDate, '2026-10-01');
  assert.equal(previousMonthPeriod(new Date('2026-12-01T09:00:00Z')).startDate, '2026-11-01');
  assert.equal(previousMonthPeriod(new Date('2027-01-02T12:00:00Z')).label, 'December 2026');
});

// ---- fake DB -------------------------------------------------------------------------------------------------
const mkDb = ({ enabled = [{ id: 'b1', business_name: 'Biz' }], recipients = [{ id: 'u1', email: 'a@example.com' }, { id: 'u2', email: 'A@example.com' }, { id: 'u3', email: 'not an email' }] } = {}) => {
  const claims = new Set(); const calls = [];
  const queryFn = async (sql, params) => {
    calls.push({ sql, params });
    if (sql === DSQL.enabledBusinesses) return { rows: enabled };
    if (sql === DSQL.claim) {
      const key = `${params[0]}|${params[1]}`;
      if (claims.has(key)) return { rows: [] };
      claims.add(key); return { rows: [{ id: claims.size }] };
    }
    if (sql === DSQL.recipients) return { rows: recipients };
    if (sql === DSQL.finish) return { rows: [] };
    if (sql === SQL.alerts) return { rows: [{ severity: 'critical', triggered: 2, resolved: 1 }] };
    if (sql === SQL.completed) return { rows: [{ n: 4 }] };
    if (sql === SQL.opened) return { rows: [{ n: 0 }] };
    if (/FROM businesses WHERE id/.test(sql)) return { rows: [{ business_name: 'Biz' }] };
    throw new Error(`unexpected sql ${sql}`);
  };
  return { queryFn, calls, claims };
};
const getReport = async () => fleet([dev()]);
const MID_DEC = new Date('2026-12-01T20:00:00Z'); // Pacific Dec 1

test('runMonthlyCheck: sends once per month; a second run/instance sends nothing', async () => {
  const db = mkDb(); const sent = [];
  const sender = async (m) => { sent.push(m); };
  const first = await runMonthlyCheck(db.queryFn, { now: MID_DEC, sender, getReport });
  assert.equal(first.ran, true);
  assert.equal(first.results[0].status, 'sent');
  assert.equal(sent.length, 1, 'one valid, de-duplicated recipient (invalid address dropped)');
  assert.equal(sent[0].to, 'a@example.com');
  const second = await runMonthlyCheck(db.queryFn, { now: new Date('2026-12-02T20:00:00Z'), sender, getReport });
  assert.equal(second.results[0].status, 'already_claimed');
  assert.equal(sent.length, 1);
});

test('concurrent claims: exactly one winner', async () => {
  const db = mkDb(); const period = previousMonthPeriod(MID_DEC);
  const ids = await Promise.all([1, 2, 3, 4].map(() => claimMonth(db.queryFn, 'b1', period)));
  assert.equal(ids.filter((i) => i !== null).length, 1);
});

test('runMonthlyCheck does nothing after day 3 (Pacific) and queries nothing', async () => {
  const db = mkDb(); const sender = async () => assert.fail('must not send');
  const r = await runMonthlyCheck(db.queryFn, { now: new Date('2026-12-04T20:00:00Z'), sender, getReport });
  assert.equal(r.ran, false);
  assert.equal(db.calls.length, 0);
});

test('window is evaluated in Pacific time: Dec 4 03:00Z is Dec 3 Pacific -> runs', async () => {
  const db = mkDb({ enabled: [] });
  assert.equal((await runMonthlyCheck(db.queryFn, { now: new Date('2026-12-04T03:00:00Z'), sender: async () => {}, getReport })).ran, true);
});

test('no recipients -> logged as no_recipients, nothing sent; enabled query is the only business source (default off)', async () => {
  const db = mkDb({ recipients: [] });
  const r = await runMonthlyCheck(db.queryFn, { now: MID_DEC, sender: async () => assert.fail('no send'), getReport });
  assert.equal(r.results[0].status, 'no_recipients');
  assert.match(DSQL.enabledBusinesses, /monthly_report_enabled = true/);
  assert.match(DSQL.recipients, /is_primary_contact = true/);
  assert.match(DSQL.recipients, /business_id = \$1/);
});

test('sender failure -> status failed, no throw, still claimed (never double-sent)', async () => {
  const db = mkDb();
  const r = await processBusinessMonth(db.queryFn, { id: 'b1' }, previousMonthPeriod(MID_DEC), { sender: async () => { throw new Error('ses down'); }, now: MID_DEC, getReport });
  assert.equal(r.status, 'failed');
  const again = await processBusinessMonth(db.queryFn, { id: 'b1' }, previousMonthPeriod(MID_DEC), { sender: async () => assert.fail('no'), now: MID_DEC, getReport });
  assert.equal(again.claimed, false);
});

test('fetchRecipients filters malformed addresses', async () => {
  const db = mkDb({ recipients: [{ email: 'ok@example.com' }, { email: 'a@b' }, { email: 'x@y.com, z@w.com' }] });
  assert.deepEqual(await fetchRecipients(db.queryFn, 'b1'), ['ok@example.com']);
});

test('period queries are tenant scoped by business id and use half-open window', async () => {
  const seen = [];
  const q = async (sql, params) => { seen.push({ sql, params }); return { rows: [] }; };
  await fetchPeriodActivity(q, 'biz-x', new Date('2026-11-01T07:00:00Z'), new Date('2026-12-01T08:00:00Z'));
  assert.equal(seen.length, 3);
  for (const c of seen) { assert.equal(c.params[0], 'biz-x'); assert.match(c.sql, /business_id = \$1/); assert.match(c.sql, /< \$3/); }
});

test('loadMonthlyReport assembles from real rows', async () => {
  const db = mkDb();
  const r = await loadMonthlyReport(db.queryFn, 'b1', previousMonthPeriod(MID_DEC), { now: MID_DEC, getReport });
  assert.equal(r.alerts.triggered, 2);
  assert.equal(r.alerts.resolved, 1);
  assert.match(r.what_we_did.join(' '), /Completed 4 service requests/);
  assert.equal(r.period.label, 'November 2026');
});

test('regression: completed-requests SQL uses status Closed + closed_at, never Completed/completed_date', () => {
  assert.match(SQL.completed, /srs\.name = 'Closed'/);
  assert.match(SQL.completed, /sr\.closed_at >= \$2 AND sr\.closed_at < \$3/);
  assert.ok(!SQL.completed.includes('Completed'));
  assert.ok(!SQL.completed.includes('completed_date'));
  assert.ok(!SQL.completed.includes('created_at'));
});
