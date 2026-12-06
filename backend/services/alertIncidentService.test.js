import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as s from './alertIncidentService.js';

const ON = { enabled: true, minSeverity: 'critical', dedupeHours: 24 };
const BIZ = '22222222-2222-4222-8222-222222222222';
const DEV = '33333333-3333-4333-8333-333333333333';

/** Fake DB: routes SQL by keyword, records every call. */
function fakeDb({ alert, existing = [], linkRows = [{ id: 'l' }], settings } = {}) {
  const calls = [];
  const q = async (text, params) => {
    calls.push({ text, params });
    if (/FROM alert_history ah/.test(text)) return { rows: alert ? [alert] : [] };
    if (/SELECT id FROM alert_incidents/.test(text)) return { rows: existing };
    if (/INSERT INTO alert_incident_alerts/.test(text)) return { rows: linkRows };
    if (/INSERT INTO alert_incidents/.test(text)) return { rows: [{ id: 'inc-new' }] };
    return { rows: [] };
  };
  return { q, calls, deps: { getSettings: async () => settings ?? ON } };
}
const alertRow = (o = {}) => ({
  id: 7, agent_id: DEV, business_id: BIZ, metric_type: 'cpu', alert_type: 'bearish',
  severity: 'critical', alert_title: 'CPU high', indicators_triggered: [], suppressed_by_maintenance: false, ...o
});
const wrote = (calls) => calls.filter(c => /^\s*(INSERT|UPDATE|DELETE)/i.test(c.text));

test('disabled by default: missing/invalid stored setting fails closed, no writes', async () => {
  assert.equal((await s.getSettings(async () => ({ rows: [] }))).enabled, false);
  assert.equal((await s.getSettings(async () => ({ rows: [{ setting_value: { enabled: 'yes' } }] }))).enabled, false);
  assert.equal((await s.getSettings(async () => ({ rows: [{ setting_value: '{bad' }] }))).enabled, false);
  const db = fakeDb({ alert: alertRow(), settings: { ...ON, enabled: false } });
  const r = await s.maybeOpenIncidentForAlert(db.q, 7, db.deps);
  assert.deepEqual([r.action, r.reason], ['skipped', 'disabled']);
  assert.equal(wrote(db.calls).length, 0);
});

test('severity thresholds', () => {
  assert.equal(s.meetsSeverity('critical', 'critical'), true);
  assert.equal(s.meetsSeverity('medium', 'critical'), false);
  assert.equal(s.meetsSeverity('high', 'critical'), false);
  assert.equal(s.meetsSeverity('warning', 'medium'), false);
  assert.equal(s.meetsSeverity('medium', 'warning'), true);
  assert.equal(s.meetsSeverity('bogus', 'low'), false);
});

test('below-severity alert is skipped without writes', async () => {
  const db = fakeDb({ alert: alertRow({ severity: 'warning' }) });
  const r = await s.maybeOpenIncidentForAlert(db.q, 7, db.deps);
  assert.equal(r.reason, 'below_severity');
  assert.equal(wrote(db.calls).length, 0);
});

test('maintenance-suppressed alert is skipped', async () => {
  const db = fakeDb({ alert: alertRow({ suppressed_by_maintenance: true }) });
  const r = await s.maybeOpenIncidentForAlert(db.q, 7, db.deps);
  assert.equal(r.reason, 'suppressed_by_maintenance');
  assert.equal(wrote(db.calls).length, 0);
});

test('alert without device/business is skipped', async () => {
  for (const o of [{ business_id: null }, { agent_id: null }]) {
    const db = fakeDb({ alert: alertRow(o) });
    assert.equal((await s.maybeOpenIncidentForAlert(db.q, 7, db.deps)).reason, 'no_device_or_business');
  }
  const db = fakeDb({ alert: null });
  assert.equal((await s.maybeOpenIncidentForAlert(db.q, 7, db.deps)).reason, 'alert_not_found');
  assert.equal((await s.maybeOpenIncidentForAlert(db.q, 'x', db.deps)).reason, 'invalid_alert_id');
});

test('opens an incident with tenant business from the device, links alert, adds system note', async () => {
  const db = fakeDb({ alert: alertRow() });
  const r = await s.maybeOpenIncidentForAlert(db.q, 7, db.deps);
  assert.deepEqual([r.action, r.incidentId], ['opened', 'inc-new']);
  const ins = db.calls.find(c => /INSERT INTO alert_incidents/.test(c.text));
  assert.equal(ins.params[0], DEV); assert.equal(ins.params[1], BIZ); assert.equal(ins.params[2], 'cpu:bearish');
  const lookup = db.calls.find(c => /FROM alert_history ah/.test(c.text));
  assert.match(lookup.text, /LEFT JOIN agent_devices ad ON ad\.id = ah\.agent_id/); // business from device, not payload
  assert.ok(db.calls.some(c => /alert_incident_notes/.test(c.text) && /Opened automatically/.test(c.params[1])));
});

test('repeat of same device+category joins the open incident (dedupe), bumps count', async () => {
  const db = fakeDb({ alert: alertRow({ id: 8 }), existing: [{ id: 'inc-1' }] });
  const r = await s.maybeOpenIncidentForAlert(db.q, 8, db.deps);
  assert.deepEqual([r.action, r.incidentId], ['joined', 'inc-1']);
  assert.equal(db.calls.some(c => /INSERT INTO alert_incidents/.test(c.text)), false);
  const upd = db.calls.find(c => /UPDATE alert_incidents/.test(c.text));
  assert.match(upd.text, /alert_count = alert_count \+ 1/); assert.deepEqual(upd.params, ['inc-1', 8]);
  const look = db.calls.find(c => /SELECT id FROM alert_incidents/.test(c.text));
  assert.match(look.text, /agent_device_id = \$1 AND business_id = \$2 AND category = \$3/);
  assert.match(look.text, /status <> 'resolved'/);
  assert.deepEqual(look.params, [DEV, BIZ, 'cpu:bearish', '24']);
});

test('already-linked alert is not double counted; lost race cleans up empty incident', async () => {
  let db = fakeDb({ alert: alertRow(), existing: [{ id: 'inc-1' }], linkRows: [] });
  assert.equal((await s.maybeOpenIncidentForAlert(db.q, 7, db.deps)).reason, 'already_linked');
  assert.equal(db.calls.some(c => /UPDATE alert_incidents/.test(c.text)), false);
  db = fakeDb({ alert: alertRow(), linkRows: [] });
  assert.equal((await s.maybeOpenIncidentForAlert(db.q, 7, db.deps)).reason, 'already_linked');
  assert.ok(db.calls.some(c => /DELETE FROM alert_incidents/.test(c.text)));
});

test('category: health checks by check_type, metrics by metric+type', () => {
  assert.equal(s.alertCategory({ alert_type: 'health_check', indicators_triggered: { check_type: 'backup_issues' } }), 'health_check:backup_issues');
  assert.equal(s.alertCategory({ alert_type: 'health_check', indicators_triggered: '{"check_type":"disk"}' }), 'health_check:disk');
  assert.equal(s.alertCategory({ alert_type: 'health_check', indicators_triggered: [] }), 'health_check:unknown');
  assert.equal(s.alertCategory({ alert_type: 'bearish', metric_type: 'memory' }), 'memory:bearish');
});

test('no-throw guarantee: DB errors are swallowed and logged', async () => {
  const orig = console.error; console.error = () => {};
  try {
    const boom = async () => { throw new Error('db down'); };
    assert.deepEqual(await s.maybeOpenIncidentForAlert(boom, 7, { getSettings: async () => ON }), { action: 'skipped', reason: 'error' });
    assert.deepEqual(await s.maybeOpenIncidentForAlert(boom, 7), { action: 'skipped', reason: 'error' }); // settings read fails
    assert.deepEqual(await s.noteAlertResolved(boom, 7), { noted: false });
    assert.doesNotThrow(() => s.fireIncidentForAlert(boom, 7));
    assert.doesNotThrow(() => s.fireAlertResolved(boom, 7));
    await new Promise(r => setImmediate(r));
  } finally { console.error = orig; }
});

test('alert resolved adds a note and never resolves the incident', async () => {
  const calls = [];
  const q = async (t, p) => { calls.push({ t, p }); return /SELECT incident_id/.test(t) ? { rows: [{ incident_id: 'inc-1' }] } : { rows: [] }; };
  assert.deepEqual(await s.noteAlertResolved(q, '7'), { noted: true, incidentId: 'inc-1' });
  assert.equal(calls.some(c => /UPDATE alert_incidents/.test(c.t)), false);
  assert.match(calls[1].p[1], /#7 was resolved/);
  assert.deepEqual(await s.noteAlertResolved(async () => ({ rows: [] }), 7), { noted: false });
  assert.deepEqual(await s.noteAlertResolved(q, "7; DROP TABLE x"), { noted: false });
});

test('settings validation', () => {
  assert.equal(s.validateSettingsInput(ON).ok, true);
  for (const bad of [null, [], { ...ON, enabled: 1 }, { ...ON, minSeverity: 'info' }, { ...ON, dedupeHours: 0 },
    { ...ON, dedupeHours: 721 }, { ...ON, dedupeHours: 1.5 }, { ...ON, extra: 1 }, { enabled: true }]) {
    assert.equal(s.validateSettingsInput(bad).ok, false, JSON.stringify(bad));
  }
});

test('saveSettings validates before writing and persists only known keys', async () => {
  let wrote1 = false;
  const out = await s.saveSettings(async () => { wrote1 = true; return { rows: [] }; }, { ...ON, dedupeHours: 'x' });
  assert.equal(out.ok, false); assert.equal(wrote1, false);
  let params;
  const ok = await s.saveSettings(async (t, p) => { params = p; return { rows: [{ setting_value: ON }] }; }, ON);
  assert.equal(ok.ok, true); assert.equal(params[0], 'alert_ticket_automation'); assert.deepEqual(JSON.parse(params[1]), ON);
});

test('note validation, list filters (injection-safe)', () => {
  assert.equal(s.validateNote('  hi ').note, 'hi');
  assert.equal(s.validateNote('   ').ok, false);
  assert.equal(s.validateNote('x'.repeat(2001)).ok, false);
  assert.equal(s.validateNote({}).ok, false);
  assert.equal(s.parseListFilters({}).ok, true);
  assert.equal(s.parseListFilters({ status: "open' OR 1=1" }).ok, false);
  assert.equal(s.parseListFilters({ business_id: 'x' }).ok, false);
  assert.equal(s.parseListFilters({ pageSize: 101 }).ok, false);
  assert.equal(s.parseListFilters({ page: 0 }).ok, false);
  assert.deepEqual(s.parseListFilters({ status: 'open', page: '2', pageSize: '10' }).value, { status: 'open', businessId: null, page: 2, pageSize: 10 });
});

test('listIncidents parameterizes filters', async () => {
  const calls = [];
  const q = async (t, p) => { calls.push({ t, p }); return { rows: [{ n: 0 }] }; };
  await s.listIncidents(q, { status: 'open', businessId: BIZ, page: 2, pageSize: 10 });
  assert.deepEqual(calls[1].p, ['open', BIZ, 10, 10]);
  assert.equal(calls[1].t.includes(BIZ), false);
});

test('ack/resolve are state-guarded; assign requires a real employee', async () => {
  assert.equal(await s.acknowledgeIncident(async () => ({ rows: [] }), 'i', 'e'), false);
  assert.equal(await s.resolveIncident(async () => ({ rows: [] }), 'i', 'e'), false);
  let r = await s.assignIncident(async (t) => (/FROM employees/.test(t) ? { rows: [] } : { rows: [{ id: 'i' }] }), 'i', 'emp', 'a');
  assert.deepEqual(r, { ok: false, reason: 'assignee_not_found' });
  r = await s.assignIncident(async (t) => (/FROM employees/.test(t) ? { rows: [{ id: 'emp' }] } : { rows: [{ id: 'i' }] }), 'i', 'emp', 'a');
  assert.equal(r.ok, true);
  r = await s.assignIncident(async () => ({ rows: [] }), 'i', null, 'a'); // unassign, no employee lookup
  assert.deepEqual(r, { ok: false, reason: 'not_found_or_resolved' });
  assert.deepEqual(await s.addNote(async () => ({ rows: [] }), 'i', 'e', ''), { ok: false, reason: 'invalid_note', errors: ['note must be 1-2000 characters'] });
  assert.equal((await s.addNote(async () => ({ rows: [] }), 'i', 'e', 'ok')).reason, 'not_found');
});

test('source guards: both choke points call the hook after the suppression check; resolve hook present', () => {
  const hist = readFileSync(new URL('./alertHistoryService.js', import.meta.url), 'utf8');
  const esc = readFileSync(new URL('./alertEscalationService.js', import.meta.url), 'utf8');
  for (const [src, needle] of [[hist, 'fireIncidentForAlert(query, savedAlert.id)'], [esc, 'fireIncidentForAlert(query, alertHistoryId)']]) {
    const hook = src.indexOf(needle);
    const sup = src.indexOf('markAlertIfSuppressed(query');
    assert.ok(sup > -1 && hook > sup, 'hook must follow the suppression check');
    assert.ok(src.slice(sup, hook).includes('return'), 'suppressed alerts return before the hook');
  }
  assert.match(hist, /fireAlertResolved\(query, alertId\)/);
});

test('migration seeds disabled setting and permissions; service_requests not touched', () => {
  const m = readFileSync(new URL('../migrations/096_alert_incidents.sql', import.meta.url), 'utf8');
  assert.match(m, /"enabled": false, "minSeverity": "critical", "dedupeHours": 24/);
  assert.match(m, /view\.alert_incidents\.enable/); assert.match(m, /manage\.alert_incidents\.enable/);
  assert.match(m, /alert_id integer NOT NULL UNIQUE REFERENCES alert_history\(id\) ON DELETE CASCADE/);
  const code = readFileSync(new URL('./alertIncidentService.js', import.meta.url), 'utf8');
  assert.equal(/INSERT INTO service_requests|UPDATE service_requests/.test(code), false);
});
