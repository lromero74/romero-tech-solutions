// Schema guard + idempotency/ordering tests for alertEscalationService (incident 2026-12-06:
// SQL was written against a non-existent alert_notifications.alert_id / metadata schema).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { alertEscalationService as svc } from './alertEscalationService.js';

const SRC_PATH = fileURLToPath(new URL('./alertEscalationService.js', import.meta.url));
const SRC = readFileSync(SRC_PATH, 'utf8');

// ---- allow-list built from the real schema (migrations 039/048/092 + prod \d, 2026-12-06) ----
const SCHEMA = {
  alert_notifications: ['id', 'alert_history_id', 'recipient_type', 'recipient_id', 'recipient_email', 'recipient_phone',
    'channel', 'status', 'subject', 'message_body', 'language', 'ses_message_id', 'twilio_sid', 'sent_at',
    'delivered_at', 'failed_at', 'error_message', 'is_escalation', 'escalation_level', 'created_at'],
  alert_history: ['id', 'alert_config_id', 'agent_id', 'metric_type', 'alert_type', 'severity', 'indicator_count',
    'indicators_triggered', 'triggered_at', 'acknowledged_at', 'acknowledged_by', 'resolved_at', 'resolved_by',
    'metric_value', 'alert_title', 'alert_description', 'notes', 'created_at', 'updated_at',
    'suppressed_by_maintenance', 'maintenance_window_id'],
  agent_devices: ['id', 'device_name', 'os_type'],
  alert_escalation_policies: ['id', 'policy_name', 'trigger_after_minutes', 'severity_levels', 'enabled', 'escalation_steps'],
  alert_configurations: ['id', 'alert_type', 'alert_name'],
  employees: ['id', 'email', 'phone', 'first_name', 'last_name', 'is_active', 'soft_delete'],
  roles: ['id', 'name'],
  employee_roles: ['employee_id', 'role_id'],
};
const KEYWORDS = new Set(`select insert into values from join left on where and or not null is in any as distinct count
  case when then end order by asc desc limit returning now extract epoch interval true false coalesce text jsonb boolean
  hours check_type payload minutes_unacknowledged`.split(/\s+/));

function sqlStatements(src) {
  const out = [];
  for (const m of src.matchAll(/`([^`]*)`/g)) {
    const body = m[1].replace(/\$\{[^}]*\}/g, ' ');
    if (/^\s*(SELECT|INSERT)\b/i.test(body)) out.push(body);
  }
  return out;
}
function unknownIdentifiers(sql) {
  const tables = [...sql.matchAll(/\b(?:from|join|into)\s+([a-z_]+)(?:\s+(?!on\b|where\b|join\b|left\b)([a-z_]+))?/gi)];
  const known = new Set();
  const aliases = new Set();
  for (const [, t, a] of tables) {
    assert.ok(SCHEMA[t], `unknown table ${t}`);
    known.add(t);
    SCHEMA[t].forEach(c => known.add(c));
    if (a) aliases.add(a);
  }
  let s = sql.replace(/'[^']*'/g, ' ').replace(/\$\d+/g, ' ').replace(/::[a-z_\[\]]+/gi, ' ').replace(/--.*$/gm, ' ');
  s = s.replace(/\bas\s+[a-z_]+/gi, ' ');
  const bad = [];
  for (const [, id] of s.matchAll(/\b([a-z_][a-z_0-9]*)\b/gi)) {
    const w = id.toLowerCase();
    if (KEYWORDS.has(w) || known.has(w) || aliases.has(w)) continue;
    bad.push(w);
  }
  return bad;
}

test('schema guard: every SQL statement references only real columns', () => {
  const stmts = sqlStatements(SRC);
  assert.ok(stmts.length >= 8, `expected to find the service SQL, found ${stmts.length}`);
  for (const sql of stmts) {
    const bad = unknownIdentifiers(sql);
    // alert_history INSERT uses `now()`-style tokens only; anything else is a schema mismatch
    assert.deepEqual(bad.filter(w => !['hour', 'day'].includes(w)), [], `unknown identifiers in: ${sql.slice(0, 80)}`);
  }
});

test('schema guard: the detector rejects the historical bad columns', () => {
  assert.ok(unknownIdentifiers('SELECT alert_id FROM alert_notifications').includes('alert_id'));
  assert.ok(unknownIdentifiers("SELECT metadata FROM alert_notifications WHERE metadata->>'x' = 'y'").includes('metadata'));
  assert.ok(unknownIdentifiers('SELECT e.phone_number FROM employees e').includes('phone_number'));
});

test('schema guard: no forbidden legacy tokens anywhere in the (comment-stripped) source', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const tok of ['alert_id', 'metadata', 'phone_number', 'subscriber_type', 'subscriber_id', 'recipient_name']) {
    assert.ok(!new RegExp(`(?<![a-z_])${tok}(?![a-z_])`).test(code), `forbidden token ${tok}`);
  }
});

// ---- stateful fake DB ----
const quiet = async (fn) => {
  const o = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, o); }
};
function makeDb({ employees = [{ id: 'e1', email: 'a@x.test', phone: '+15550001', first_name: 'A', last_name: 'B' }], failIdem = false } = {}) {
  const db = { rows: [], idemQueries: 0, failIdem, employeesSql: [] };
  db.query = async (text, params) => {
    if (/FROM alert_notifications/.test(text)) {
      db.idemQueries++;
      if (db.failIdem) throw new Error('boom');
      const [id, lvl] = params;
      return { rows: db.rows.filter(r => r.alert_history_id === id && r.is_escalation === true && r.escalation_level === lvl)
        .map(r => ({ recipient_id: r.recipient_id, channel: r.channel, status: r.status, error_message: r.error_message ?? null, age_minutes: 0 })) };
    }
    if (/INSERT INTO alert_notifications/.test(text)) {
      db.rows.push({ alert_history_id: params[0], recipient_type: params[1], recipient_id: params[2], channel: params[5], status: params[6], error_message: params[7], is_escalation: true, escalation_level: params[10] });
      return { rows: [] };
    }
    if (/FROM employees/.test(text)) { db.employeesSql.push(text); return { rows: employees }; }
    throw new Error('unexpected SQL ' + text);
  };
  return db;
}
const POLICY = { id: 1, policy_name: 'P', trigger_after_minutes: 30, severity_levels: ['critical'],
  escalation_steps: [
    { order: 1, wait_minutes: 0, escalate_to_roles: ['admin'], notify_email: false, notify_sms: false, notify_websocket: true },
    { order: 2, wait_minutes: 30, escalate_to_roles: ['executive'], notify_email: false, notify_sms: false, notify_websocket: true },
  ] };
const ALERT = { id: 42, alert_title: 'Disk', severity: 'critical', agent_name: 'pc', minutes_unacknowledged: 120 };

async function withDb(db, fn) {
  const origQ = svc._query, origWs = (await import('./websocketService.js')).websocketService;
  const savedBroadcast = origWs.broadcastToEmployee;
  origWs.broadcastToEmployee = () => true;
  svc._query = db.query; svc._stepClaims.clear(); svc._warnedNoSteps.clear();
  try { return await quiet(() => fn(db)); } finally { svc._query = origQ; origWs.broadcastToEmployee = savedBroadcast; svc._stepClaims.clear(); }
}

test('_loadStepDeliveryRows: rows for the alert+step from real columns, throws on DB error', async () => {
  const db = makeDb();
  await withDb(db, async () => {
    assert.deepEqual(await svc._loadStepDeliveryRows(42, 1), []);
    db.rows.push({ alert_history_id: 42, is_escalation: true, escalation_level: 1, recipient_id: 'e1', channel: 'email', status: 'sent' });
    assert.equal((await svc._loadStepDeliveryRows(42, 1)).length, 1);
    assert.deepEqual(await svc._loadStepDeliveryRows(42, 2), []);
    db.failIdem = true;
    await assert.rejects(() => svc._loadStepDeliveryRows(42, 1));
  });
});

test('fail closed: idempotency error => nothing sent, warned once', async () => {
  const db = makeDb({ failIdem: true });
  await withDb(db, async () => {
    const warns = []; const w = console.warn; console.warn = (m) => warns.push(m);
    const r = [await svc._escalateAlert(ALERT, POLICY), await svc._escalateAlert(ALERT, POLICY)];
    console.warn = w;
    assert.deepEqual(r, [false, false]);
    assert.equal(db.rows.length, 0);
    assert.equal(warns.length, 1);
  });
});

test('ordering: steps 1 and 2 due => step 1, then step 2 next cycle, then nothing', async () => {
  const db = makeDb();
  await withDb(db, async () => {
    assert.equal(await svc._escalateAlert(ALERT, POLICY), true);
    assert.deepEqual([...new Set(db.rows.map(r => r.escalation_level))], [1]);
    svc._stepClaims.clear(); // isolate the DB path from the memo
    assert.equal(await svc._escalateAlert(ALERT, POLICY), true);
    assert.deepEqual([...new Set(db.rows.map(r => r.escalation_level))], [1, 2]);
    svc._stepClaims.clear();
    assert.equal(await svc._escalateAlert(ALERT, POLICY), false);
    assert.equal(db.rows.length, 2);
  });
});

test('exactly one send per step across repeated cycles (DB + memo)', async () => {
  const db = makeDb();
  await withDb(db, async () => {
    for (let i = 0; i < 6; i++) await svc._escalateAlert(ALERT, POLICY);
    assert.equal(db.rows.filter(r => r.escalation_level === 1).length, 1);
    assert.equal(db.rows.filter(r => r.escalation_level === 2).length, 1);
  });
});

test('memo: a failed log write cannot cause a second send of the same step in-process', async () => {
  const db = makeDb();
  const inner = db.query;
  db.query = async (t, p) => { if (/INSERT INTO alert_notifications/.test(t)) throw new Error('log write failed'); return inner(t, p); };
  await withDb(db, async () => {
    let sent = 0;
    const ws = (await import('./websocketService.js')).websocketService;
    ws.broadcastToEmployee = () => { sent++; return true; };
    const only1 = { ...POLICY, escalation_steps: [POLICY.escalation_steps[0]] };
    await svc._escalateAlert(ALERT, only1);
    await svc._escalateAlert(ALERT, only1);
    await svc._escalateAlert(ALERT, only1);
    assert.equal(sent, 1);
    // expires after 10 minutes
    assert.equal(svc._stepRecentlyClaimed(42, 1, Date.now() + 11 * 60 * 1000), false);
  });
});

test('employee query excludes inactive/soft-deleted and notification rows carry escalation fields', async () => {
  const db = makeDb();
  await withDb(db, async () => {
    await svc._findEmployeesWithRoles(['admin']);
    assert.match(db.employeesSql[0], /e\.is_active = true/);
    assert.match(db.employeesSql[0], /COALESCE\(e\.soft_delete, false\) = false/);
    await svc._escalateAlert(ALERT, POLICY);
    const row = db.rows[0];
    assert.equal(row.is_escalation, true);
    assert.equal(row.escalation_level, 1);
    assert.equal(row.alert_history_id, 42);
    assert.equal(row.recipient_type, 'employee');
  });
});

test('duplicate employee across roles is notified once', async () => {
  const e = { id: 'e1', email: 'a@x.test', phone: null, first_name: 'A', last_name: 'B' };
  const db = makeDb({ employees: [e, { ...e }] });
  await withDb(db, async () => {
    await svc._escalateAlert(ALERT, POLICY);
    assert.equal(db.rows.length, 1);
  });
});
