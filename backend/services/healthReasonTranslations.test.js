import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { scoreDevice, HEALTH_REASON_CODES, toClientView } from './fleetReportService.js';
import {
  ACTION_CODES, WHAT_WE_DID_CODES, buildMonthlyReport, makeTranslator, renderReportHtml, renderReportText, reportSubject
} from './monthlyReportService.js';
import { sendReportToRecipients, fetchRecipientEntries, normalizeLanguage, SQL as DSQL } from './monthlyReportDelivery.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION = readFileSync(path.join(dir, '../migrations/104_health_reason_translations.sql'), 'utf8');

// key -> {en, es} parsed from the VALUES list of the migration
const ROWS = new Map();
// Dictionary the email loads at runtime = 098 (monthly report UI strings) + 104; ROWS104 is 104 alone.
const ROWS104 = new Map();
const M098 = readFileSync(path.join(dir, '../migrations/098_monthly_report_translations.sql'), 'utf8');
for (const m of M098.matchAll(/^\s+\('client', '([^']+)', '((?:[^']|'')*)', '((?:[^']|'')*)'\)/gm)) {
  ROWS.set(m[1], { en: m[2].replace(/''/g, "'"), es: m[3].replace(/''/g, "'") });
}
for (const m of MIGRATION.matchAll(/^\s+\('client', '([^']+)', '((?:[^']|'')*)', '((?:[^']|'')*)'\)/gm)) {
  ROWS.set(m[1], { en: m[2].replace(/''/g, "'"), es: m[3].replace(/''/g, "'") });
  ROWS104.set(m[1], ROWS.get(m[1]));
}
const placeholders = (s) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((x) => x[1]).sort();

const NOW = new Date('2026-12-06T12:00:00Z');
const MIN = 60000; const HOUR = 60 * MIN;
const ok = (o = {}) => ({
  last_heartbeat: new Date(NOW - MIN), metric_collected_at: new Date(NOW - MIN), os_type: 'windows', disk_percent: 40,
  patches_available: 0, security_patches_available: 0, eol_status: 'active', disk_failures_predicted: 0,
  antivirus_enabled: true, antivirus_up_to_date: true, firewall_enabled: true, backups_with_issues: 0, ...o
});
// Scenarios that together emit every reason code scoreDevice can produce.
const SCENARIOS = [
  [ok({ last_heartbeat: null }), {}],
  [ok({ last_heartbeat: new Date(NOW - 25 * HOUR) }), {}],
  [ok({ last_heartbeat: new Date(NOW - 30 * MIN) }), {}],
  [ok({ metric_collected_at: null }), {}],
  [ok({ disk_percent: 96.4 }), {}], [ok({ disk_percent: 86 }), {}],
  [ok({ disk_failures_predicted: 1 }), {}],
  [ok({ eol_status: 'eol' }), {}], [ok({ eol_status: 'approaching_eol' }), {}],
  [ok({ security_patches_available: 3 }), {}], [ok({ patches_available: 2 }), {}],
  [ok({ antivirus_enabled: false, firewall_enabled: false }), {}],
  [ok({ antivirus_enabled: false }), {}], [ok({ firewall_enabled: false }), {}],
  [ok({ antivirus_up_to_date: false }), {}], [ok({ backups_with_issues: 1 }), {}],
  [ok(), { critical: 2 }], [ok(), { high: 1, warning: 2 }]
];
const emitted = SCENARIOS.flatMap(([d, a]) => scoreDevice(d, a, NOW).reasons);

test('scenarios emit exactly the documented closed list of reason codes', () => {
  assert.deepEqual([...new Set(emitted.map((r) => r.code))].sort(), Object.keys(HEALTH_REASON_CODES).sort());
});

test('every reason has code, primitive params matching the documented list, and an English message', () => {
  for (const r of emitted) {
    assert.ok(r.code && typeof r.message === 'string' && r.message);
    assert.deepEqual(Object.keys(r.params).sort(), [...HEALTH_REASON_CODES[r.code]].sort(), r.code);
    for (const v of Object.values(r.params)) assert.ok(['number', 'string'].includes(typeof v));
  }
  const disk = emitted.find((r) => r.code === 'disk_critical');
  assert.deepEqual(disk.params, { percent: 96 });
});

test('migration 104 has en+es for every reason code, with the same placeholders as the params', () => {
  for (const [code, params] of Object.entries(HEALTH_REASON_CODES)) {
    const row = ROWS.get(`client.devices.reason.${code}`);
    assert.ok(row, `missing key for ${code}`);
    assert.ok(row.en && row.es && row.en !== row.es, code);
    assert.deepEqual(placeholders(row.en), [...params].sort(), `en placeholders ${code}`);
    assert.deepEqual(placeholders(row.es), [...params].sort(), `es placeholders ${code}`);
  }
});

test('English migration value matches the server message for every emitted reason (interpolated)', () => {
  const t = makeTranslator(Object.fromEntries([...ROWS].map(([k, v]) => [k, v.en])));
  for (const r of emitted) {
    const msg = t(`client.devices.reason.${r.code}`, r.params, 'MISSING');
    assert.equal(msg.replace('(s)', '').replace('(s)', ''), r.message.replace('(s)', '').replace('(s)', ''), r.code);
  }
});

test('migration 104 has en+es for every recommended action and what-we-did code and the email chrome keys', () => {
  for (const c of ACTION_CODES) assert.ok(ROWS.has(`client.monthlyReport.action.${c}`), c);
  for (const [c, params] of Object.entries(WHAT_WE_DID_CODES)) {
    const row = ROWS.get(`client.monthlyReport.did.${c}`);
    assert.ok(row, c);
    assert.deepEqual(placeholders(row.es), [...params].sort());
  }
  for (const [k, v] of ROWS) assert.ok(v.en && v.es, k);
  assert.match(MIGRATION, /ON CONFLICT \(key_id, language_id\) DO NOTHING/);
  assert.match(MIGRATION, /ROLLBACK/);
});

test('toClientView exposes severity, code, params and message', () => {
  const dev = { id: 1, device_name: 'A', health: scoreDevice(ok({ disk_percent: 90 }), {}, NOW), uptime: { percent: 1 } };
  const view = toClientView({ generated_at: 'x', period: {}, businesses: [{ summary: {}, devices: [dev] }] });
  assert.deepEqual(view.devices[0].health_reasons, [{ severity: 'amber', code: 'disk_warning', params: { percent: 90 }, message: 'Disk is 90% full' }]);
});

const dict = Object.fromEntries([...ROWS].map(([k, v]) => [k, v.es]));
const fleet = (devs) => ({ businesses: [{ business_name: 'Biz', summary: { health: { green: 0, amber: 0, red: 1 } }, devices: devs }] });
const report = () => buildMonthlyReport(fleet([{ device_name: 'PC', health: scoreDevice(ok({ disk_percent: 97, patches_available: 2 }), { critical: 1 }, NOW), uptime: {} }]),
  { periodLabel: 'November 2026', resolvedAlertsCount: 2, alerts: [{ severity: 'critical', triggered: 2, resolved: 2 }] });

test('monthly report carries structured reasons/actions/did items alongside the English strings', () => {
  const r = report();
  const d = r.needs_attention[0];
  assert.equal(d.reasons.length, d.reason_items.length);
  assert.ok(d.reason_items.every((x) => x.code && x.params));
  assert.ok(d.recommended_action_codes.includes('disk_critical'));
  assert.deepEqual(r.what_we_did_items, [{ code: 'alertsResolved', params: { count: 2 }, message: r.what_we_did[0] }]);
});

test('email renders in Spanish with a Spanish dictionary and in English without one', () => {
  const r = report();
  const t = makeTranslator(dict);
  const es = renderReportHtml(r, t, 'es');
  assert.match(es, /<html lang="es">/);
  assert.match(es, /El disco está lleno al 97%/);
  assert.match(es, /Resolvimos 2 alerta\(s\)/);
  assert.match(es, /Dispositivos que necesitan atención/);
  assert.match(renderReportText(r, t), /Recomendado: /);
  assert.equal(reportSubject(r, t), 'Su informe mensual de estado de TI - November 2026');
  const en = renderReportHtml(r);
  assert.match(en, /Disk is 97% full/);
  assert.match(en, /<html lang="en">/);
  assert.doesNotMatch(en, /Recomendado/);
});

test('missing keys fall back to English per string', () => {
  const t = makeTranslator({ 'client.devices.reason.disk_critical': 'Disco {{percent}}%' });
  const html = renderReportHtml(report(), t, 'es');
  assert.match(html, /Disco 97%/);
  assert.match(html, /Our team has been alerted/);
});

test('delivery groups by recipient language, loads strings once per non-English language, English never queries', async () => {
  const sent = []; const loads = [];
  await sendReportToRecipients(report(), [{ email: 'a@x.com', language: 'es' }, { email: 'b@x.com', language: 'en' }, { email: 'c@x.com', language: 'es' }, 'd@x.com'],
    async (m) => { sent.push(m); }, { loadStrings: async (l) => { loads.push(l); return dict; } });
  assert.deepEqual(loads, ['es']);
  assert.match(sent[0].html, /El disco está lleno/);
  assert.match(sent[1].html, /Disk is 97% full/);
  assert.equal(sent[2].html, sent[0].html);
  assert.match(sent[3].subject, /Your monthly IT health report/);
});

test('recipient language comes from users.language_preference and defaults to English', async () => {
  assert.match(DSQL.recipients, /u\.language_preference/);
  assert.equal(normalizeLanguage('es'), 'es'); assert.equal(normalizeLanguage('ES-MX'), 'es');
  assert.equal(normalizeLanguage(null), 'en'); assert.equal(normalizeLanguage('fr'), 'en');
  const rows = [{ email: 'a@x.com', language_preference: 'es' }, { email: 'b@x.com', language_preference: null }];
  assert.deepEqual(await fetchRecipientEntries(async () => ({ rows }), 'b1'), [{ email: 'a@x.com', language: 'es' }, { email: 'b@x.com', language: 'en' }]);
});
