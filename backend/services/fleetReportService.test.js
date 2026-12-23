import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreDevice, lastSeenBucket, computeUptime, rollupUptime, computePatchCompliance, summarizeBusiness,
  escapeCsvCell, buildFleetCsv, getFleetReport, toClientView, clampDays, fetchOpenAlertsByDevice, SQL, OPEN_ALERTS_WINDOW_DAYS
} from './fleetReportService.js';

const NOW = new Date('2026-12-06T12:00:00Z');
const ago = (ms) => new Date(NOW.getTime() - ms);
const MIN = 60000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
const healthy = (o = {}) => ({
  last_heartbeat: ago(MIN), metric_collected_at: ago(MIN), os_type: 'windows', disk_percent: 40,
  patches_available: 0, security_patches_available: 0, eol_status: 'active', disk_failures_predicted: 0,
  antivirus_enabled: true, antivirus_up_to_date: true, firewall_enabled: true, backups_with_issues: 0, ...o
});
const codes = (r) => r.reasons.map((x) => x.code);

test('lastSeenBucket thresholds', () => {
  assert.equal(lastSeenBucket(null, NOW), 'never');
  assert.equal(lastSeenBucket(ago(9 * MIN), NOW), 'online');
  assert.equal(lastSeenBucket(ago(10 * MIN), NOW), 'recent');
  assert.equal(lastSeenBucket(ago(23 * HOUR), NOW), 'recent');
  assert.equal(lastSeenBucket(ago(2 * DAY), NOW), 'days');
  assert.equal(lastSeenBucket(ago(8 * DAY), NOW), 'stale');
});

test('healthy device is green with no reasons', () => {
  assert.deepEqual(scoreDevice(healthy(), {}, NOW), { status: 'green', reasons: [] });
});

test('red rules', () => {
  assert.ok(codes(scoreDevice(healthy({ last_heartbeat: null }), {}, NOW)).includes('never_reported'));
  assert.equal(scoreDevice(healthy({ last_heartbeat: ago(25 * HOUR) }), {}, NOW).status, 'red');
  assert.ok(codes(scoreDevice(healthy({ disk_percent: 95 }), {}, NOW)).includes('disk_critical'));
  assert.ok(codes(scoreDevice(healthy({ disk_failures_predicted: 1 }), {}, NOW)).includes('disk_failing'));
  assert.ok(codes(scoreDevice(healthy({ eol_status: 'eol' }), {}, NOW)).includes('os_end_of_life'));
  assert.equal(scoreDevice(healthy(), { critical: 1 }, NOW).status, 'red');
  const both = scoreDevice(healthy({ antivirus_enabled: false, firewall_enabled: false }), {}, NOW);
  assert.equal(both.status, 'red');
  assert.deepEqual(codes(both), ['protection_off']);
});

test('amber rules', () => {
  const a = (o, alerts) => scoreDevice(healthy(o), alerts || {}, NOW);
  assert.deepEqual(codes(a({ last_heartbeat: ago(30 * MIN) })), ['offline']);
  assert.deepEqual(codes(a({ disk_percent: 85 })), ['disk_warning']);
  assert.deepEqual(codes(a({ security_patches_available: 2, patches_available: 5 })), ['security_patches']);
  assert.deepEqual(codes(a({ patches_available: 3 })), ['patches_pending']);
  assert.deepEqual(codes(a({ eol_status: 'approaching_eol' })), ['os_eol_soon']);
  assert.deepEqual(codes(a({ antivirus_enabled: false })), ['antivirus_off']);
  assert.deepEqual(codes(a({ antivirus_up_to_date: false })), ['antivirus_outdated']);
  assert.deepEqual(codes(a({ firewall_enabled: false })), ['firewall_off']);
  assert.deepEqual(codes(a({ backups_with_issues: 1 })), ['backup_issues']);
  assert.deepEqual(codes(a({}, { high: 2 })), ['open_alerts']);
  assert.deepEqual(codes(a({}, { warning: 3 })), ['open_alerts']);
  assert.equal(a({}, { medium: 5, low: 5 }).status, 'green');
  assert.equal(a({ firewall_enabled: false }).status, 'amber');
});

test('firewall only scored on windows/macos; antivirus on windows only', () => {
  assert.equal(scoreDevice(healthy({ os_type: 'linux', firewall_enabled: false }), {}, NOW).status, 'green');
  assert.deepEqual(codes(scoreDevice(healthy({ os_type: 'macos', firewall_enabled: false }), {}, NOW)), ['firewall_off']);
  assert.deepEqual(codes(scoreDevice(healthy({ os_type: 'darwin', firewall_enabled: false }), {}, NOW)), ['firewall_off']);
});

test('non-Windows devices are not penalised for missing antivirus; no metrics yet is amber', () => {
  assert.equal(scoreDevice(healthy({ os_type: 'linux', antivirus_enabled: false, antivirus_up_to_date: false }), {}, NOW).status, 'green');
  assert.deepEqual(codes(scoreDevice({ last_heartbeat: ago(MIN), metric_collected_at: null }, {}, NOW)), ['no_metrics']);
});

test('worst severity wins and reasons are all listed', () => {
  const r = scoreDevice(healthy({ disk_percent: 99, patches_available: 1 }), {}, NOW);
  assert.equal(r.status, 'red');
  assert.deepEqual(codes(r), ['disk_critical', 'patches_pending']);
});

test('uptime math', () => {
  const start = ago(30 * DAY);
  const full = computeUptime(30 * 96, start, NOW);
  assert.equal(full.expected_buckets, 2880);
  assert.equal(full.percent, 100);
  assert.equal(computeUptime(1440, start, NOW).percent, 50);
  assert.equal(computeUptime(999999, start, NOW).percent, 100, 'capped at 100');
  assert.equal(computeUptime(0, start, NOW).percent, 0);
  assert.equal(computeUptime(5, NOW, NOW).percent, null, 'empty window -> null, not 0 or 100');
  assert.equal(computeUptime(1, start, NOW).estimate, true);
});

test('rollupUptime is bucket-weighted and ignores empty windows', () => {
  const r = rollupUptime([{ up_buckets: 90, expected_buckets: 100 }, { up_buckets: 0, expected_buckets: 0 }, { up_buckets: 10, expected_buckets: 100 }]);
  assert.equal(r.percent, 50);
  assert.equal(rollupUptime([]).percent, null);
});

test('patch compliance', () => {
  const c = computePatchCompliance([
    { metric_collected_at: NOW, patches_available: 0, security_patches_available: 0 },
    { metric_collected_at: NOW, patches_available: 4, security_patches_available: 1 },
    { metric_collected_at: NOW, patches_available: 2, security_patches_available: 0 },
    { metric_collected_at: null, patches_available: 0, security_patches_available: 0 }
  ]);
  assert.equal(c.devices_assessed, 3);
  assert.equal(c.devices_not_assessed, 1);
  assert.equal(c.percent_no_pending_patches, 33.3);
  assert.equal(c.percent_no_security_patches_pending, 66.7);
  assert.equal(c.devices_with_security_patches_pending, 1);
  assert.equal(c.total_pending_patches, 6);
  assert.equal(computePatchCompliance([]).percent_no_pending_patches, null);
});

test('unknown scan is amber-flagged, never scored clean', () => {
  const r = scoreDevice(healthy({ patches_available: 0, patch_scan_ok: false }), {}, NOW);
  assert.ok(codes(r).includes('patch_status_unknown'));
  assert.notEqual(r.status, 'green');
});

test('wedged update service is red-flagged with a reboot finding', () => {
  const r = scoreDevice(healthy({ patches_available: 0, patch_scan_ok: false, update_service_stuck: true }), {}, NOW);
  assert.ok(codes(r).includes('update_service_stuck'));
  assert.equal(r.status, 'red');
  // The generic unknown flag still fires alongside the specific one.
  assert.ok(codes(r).includes('patch_status_unknown'));
});

test('no stuck finding for healthy or legacy rows', () => {
  assert.ok(!codes(scoreDevice(healthy(), {}, NOW)).includes('update_service_stuck'));
  assert.ok(!codes(scoreDevice(healthy({ patch_scan_ok: false }), {}, NOW)).includes('update_service_stuck'));
});

test('patch compliance excludes unknown scans from clean counts and totals', () => {
  const c = computePatchCompliance([
    { metric_collected_at: NOW, patches_available: 0, security_patches_available: 0 },
    { metric_collected_at: NOW, patches_available: 0, security_patches_available: 0, patch_scan_ok: false },
  ]);
  assert.equal(c.devices_assessed, 2);
  assert.equal(c.devices_patch_scan_unknown, 1);
  assert.equal(c.devices_no_pending_patches, 1);
  assert.equal(c.total_pending_patches, 0);
});

test('CSV escaping and formula-injection guard', () => {
  assert.equal(escapeCsvCell('plain'), 'plain');
  assert.equal(escapeCsvCell(null), '');
  assert.equal(escapeCsvCell('a,b'), '"a,b"');
  assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(escapeCsvCell('line1\nline2'), '"line1\nline2"');
  for (const bad of ['=SUM(A1)', '+1+1', '-2+3', '@SUM(A1)', '  =cmd', '\t=x']) {
    assert.ok(escapeCsvCell(bad).replace(/^"/, '').startsWith("'"), `guarded: ${JSON.stringify(bad)}`);
  }
  assert.equal(escapeCsvCell('=1,2'), `"'=1,2"`);
  assert.equal(escapeCsvCell(-5), '-5', 'real numbers are not mangled');
  assert.equal(escapeCsvCell(NOW), '2026-12-06T12:00:00.000Z');
});

const mkQuery = (devices, alerts = [], buckets = []) => {
  const calls = [];
  const fn = async (sql, params) => {
    calls.push({ sql, params });
    if (/FROM agent_devices/.test(sql)) return { rows: params[0] ? devices.filter((d) => d.business_id === params[0]) : devices };
    if (/FROM alert_history/.test(sql)) return { rows: alerts };
    if (/FROM agent_metrics/.test(sql)) return { rows: buckets };
    throw new Error('unexpected sql');
  };
  return { fn, calls };
};
const dev = (id, biz, o = {}) => ({ id, business_id: biz, business_name: `Biz ${biz}`, device_name: `=evil-${id}`, hostname: `h${id}`, os_type: 'windows', created_at: ago(60 * DAY), ...healthy(), ...o });

test('getFleetReport groups per business, scopes follow-up queries to scoped device ids, CSV guards names', async () => {
  const { fn, calls } = mkQuery(
    [dev('d1', 'bA'), dev('d2', 'bA', { patches_available: 2 }), dev('d3', 'bB')],
    [{ agent_id: 'd1', severity: 'critical', n: 1 }, { agent_id: 'd2', severity: 'weird', n: 9 }, { agent_id: 'd3', severity: 'warning', n: 2 }],
    [{ agent_device_id: 'd1', buckets: 2880 }]
  );
  const rep = await getFleetReport(fn, { now: NOW });
  assert.equal(rep.businesses.length, 2);
  const a = rep.businesses.find((b) => b.business_id === 'bA');
  assert.equal(a.summary.device_count, 2);
  assert.equal(a.summary.open_alerts.critical, 1);
  assert.equal(a.summary.open_alerts.total, 1, 'unknown severities ignored');
  assert.equal(a.summary.health.red, 1);
  assert.equal(a.devices[0].uptime.percent, 100);
  assert.equal(a.devices[1].uptime.percent, 0);
  assert.equal(rep.period.uptime_is_estimate, true);
  assert.equal(rep.open_alerts_window_days, 30);
  assert.equal(rep.businesses.find((b) => b.business_id === 'bB').summary.open_alerts.warning, 2);
  assert.equal(toClientView(rep).open_alerts_window_days, 30);
  assert.deepEqual(calls[1].params[0], ['d1', 'd2', 'd3']);
  const csv = buildFleetCsv(rep);
  assert.ok(csv.includes("'=evil-d1"));
  assert.ok(!/(^|,)=evil/m.test(csv));
  const only = await getFleetReport(fn, { businessId: 'bB', now: NOW });
  assert.deepEqual(only.businesses.map((b) => b.business_id), ['bB']);
});

test('toClientView whitelists fields and handles an empty fleet', async () => {
  const { fn } = mkQuery([dev('d1', 'bA')]);
  const v = toClientView(await getFleetReport(fn, { businessId: 'bA', now: NOW }));
  const keys = Object.keys(v.devices[0]).sort();
  assert.deepEqual(keys, ['device_name', 'disk_percent', 'health_reasons', 'health_status', 'hostname', 'id', 'last_heartbeat',
    'last_seen_bucket', 'os_type', 'os_version', 'patches_available', 'security_patches_available', 'uptime_percent'].sort());
  assert.ok(!JSON.stringify(v).includes('bA'), 'no business id leaks');
  const empty = toClientView(await getFleetReport(mkQuery([]).fn, { businessId: 'bZ', now: NOW }));
  assert.equal(empty.devices.length, 0);
  assert.equal(empty.summary.device_count, 0);
});

test('clampDays and empty id list short-circuits', async () => {
  assert.equal(clampDays('abc'), 30);
  assert.equal(clampDays(0), 30);
  assert.equal(clampDays(500), 90);
  assert.equal(clampDays('7'), 7);
  assert.equal((await fetchOpenAlertsByDevice(async () => { throw new Error('no query'); }, [])).size, 0);
});

test('summarizeBusiness on empty list does not throw', () => {
  assert.equal(summarizeBusiness([]).device_count, 0);
});

test('SQL is exported, has no decommissioned_at, and the alert query is windowed', async () => {
  assert.deepEqual(Object.keys(SQL).sort(), ['alerts', 'devices', 'uptime']);
  assert.ok(!SQL.devices.includes('decommissioned_at'));
  assert.match(SQL.alerts, /resolved_at IS NULL[\s\S]*triggered_at >= \$2/);
  let params;
  await fetchOpenAlertsByDevice(async (sql, p) => { params = p; return { rows: [] }; }, ['d1'], NOW);
  assert.equal(params[1].getTime(), NOW.getTime() - OPEN_ALERTS_WINDOW_DAYS * DAY);
});
