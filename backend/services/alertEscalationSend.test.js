// Escalation senders (incident 2026-12-06: email/SMS/websocket all failed because the code called
// APIs that did not exist). These tests bind the service to the REAL helper names and signatures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alertEscalationService as svc, buildEscalationMessage, describeSendError, MAX_SEND_ATTEMPTS,
} from './alertEscalationService.js';
import { emailService } from './emailService.js';
import { twilioService } from './twilioService.js';
import { websocketService } from './websocketService.js';

const quiet = async (fn) => {
  const o = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, o); }
};
const EMP = { id: 'e1', email: 'a@x.test', phone: '(555) 000-1111', first_name: 'Ann', last_name: 'Lee' };
const ALERT = { id: 7, alert_title: 'Disk <b>full</b>', severity: 'critical', agent_name: 'PC-1', alert_description: 'C: at 99%', minutes_unacknowledged: 31 };
const STEP = { order: 1, wait_minutes: 0, escalate_to_roles: ['admin'], notify_email: true, notify_sms: true, notify_websocket: true };
const POLICY = { id: 1, policy_name: 'P', trigger_after_minutes: 30, severity_levels: ['critical'], escalation_steps: [STEP] };

function harness({ rows = [], employees = [EMP], email, sms, ws, ready = true } = {}) {
  const h = { rows: [...rows], calls: { email: [], sms: [], ws: [] } };
  svc._query = async (text, params) => {
    if (/FROM alert_notifications/.test(text)) {
      return { rows: h.rows.filter(r => r.alert_history_id === params[0] && r.escalation_level === params[1]) };
    }
    if (/INSERT INTO alert_notifications/.test(text)) {
      h.rows.push({ alert_history_id: params[0], recipient_id: params[2], recipient_phone: params[4], channel: params[5], status: params[6], error_message: params[7], escalation_level: params[10], age_minutes: 0 });
      return { rows: [] };
    }
    if (/FROM employees/.test(text)) return { rows: employees };
    throw new Error('unexpected SQL ' + text);
  };
  svc._senders = {
    emailService: { sendRawEmail: async (o) => { h.calls.email.push(o); if (email) throw email; } },
    twilioService: { isReady: () => ready, sendSMS: async (to, msg) => { h.calls.sms.push([to, msg]); if (sms) throw sms; } },
    websocketService: { broadcastToEmployee: (id, m) => { h.calls.ws.push([id, m]); return ws === undefined ? true : ws; } },
  };
  svc._stepClaims.clear(); svc._warnedNoSteps.clear();
  return h;
}
const restore = () => {
  svc._senders = { emailService, twilioService, websocketService };
  svc._query = (t, p) => import('../config/database.js').then(m => m.query(t, p));
  svc._stepClaims.clear();
};
const run = async (h, fn) => { try { return await quiet(fn); } finally { restore(); } };

test('every API the sender calls really exists on the real singletons', () => {
  assert.equal(typeof emailService.sendRawEmail, 'function');
  assert.equal(typeof twilioService.sendSMS, 'function');
  assert.equal(typeof twilioService.isReady, 'function');
  assert.equal(typeof websocketService.broadcastToEmployee, 'function');
  assert.equal(typeof buildEscalationMessage, 'function');
});

test('websocketService.broadcastToEmployee emits to that employee only and reports delivery', () => {
  const emitted = [];
  const mk = (uid) => ({ userId: uid, emit: (t, d) => emitted.push([uid, t, d]) });
  const sockets = new Map([['s1', mk('e1')], ['s2', mk('e2')]]);
  const saved = [websocketService.io, new Set(websocketService.adminSockets)];
  websocketService.io = { sockets: { sockets } };
  websocketService.adminSockets = new Set(['s1', 's2']);
  try {
    assert.equal(websocketService.broadcastToEmployee('e1', { type: 'alert:escalated', data: { a: 1 } }), true);
    assert.deepEqual(emitted, [['e1', 'alert:escalated', { a: 1 }]]);
    assert.equal(websocketService.broadcastToEmployee('nobody', { type: 'x', data: {} }), false);
  } finally { websocketService.io = saved[0]; websocketService.adminSockets = saved[1]; }
});

test('each channel is called with the right args; rows recorded sent', async () => {
  const h = harness();
  await run(h, async () => {
    assert.equal(await svc._escalateAlert(ALERT, POLICY), true);
  });
  assert.equal(h.calls.email.length, 1);
  assert.equal(h.calls.email[0].to, 'a@x.test');
  assert.match(h.calls.email[0].subject, /ESCALATED/);
  assert.equal(h.calls.sms[0][0], '(555) 000-1111'); // sendSMS normalises to E.164 itself
  assert.match(h.calls.sms[0][1], /Disk <b>full<\/b>|step 1/);
  assert.equal(h.calls.ws[0][0], 'e1');
  assert.equal(h.calls.ws[0][1].type, 'alert:escalated');
  assert.deepEqual(h.rows.map(r => [r.channel, r.status]).sort(), [['email', 'sent'], ['sms', 'sent'], ['websocket', 'sent']]);
});

test('message builder: structure present and an XSS payload is escaped in html', () => {
  const evil = { ...ALERT, alert_title: '<script>alert(1)</script>', agent_name: '"><img src=x onerror=1>', alert_description: "<svg onload=1>&'" };
  const m = buildEscalationMessage(evil, STEP, { ...EMP, first_name: '<i>Ann</i>' }, { dashboardUrl: 'javascript:alert(1)' });
  assert.ok(!/<script|<img|<svg|<i>/.test(m.html), m.html);
  assert.ok(m.html.includes('&lt;script&gt;'));
  assert.ok(!m.html.includes('javascript:'));
  assert.match(m.html, /Escalation step 1/);
  assert.match(m.text, /Escalation step 1/);
  assert.match(m.subject, /^\[ESCALATED\] CRITICAL:/);
  assert.ok(!/[\r\n]/.test(buildEscalationMessage({ ...ALERT, alert_title: 'a\r\nBcc: x@y' }, STEP, EMP).subject));
  assert.ok(m.sms.length <= 300 && !m.sms.includes('\n'));
});

test('email failure records the error and SMS + websocket still send', async () => {
  const h = harness({ email: new TypeError("Cannot read properties of undefined (reading 'replace')") });
  await run(h, () => svc._escalateAlert(ALERT, POLICY));
  const byCh = Object.fromEntries(h.rows.map(r => [r.channel, r]));
  assert.equal(byCh.email.status, 'failed');
  assert.match(byCh.email.error_message, /replace/);
  assert.equal(byCh.sms.status, 'sent');
  assert.equal(byCh.websocket.status, 'sent');
});

test('Twilio plain-object errors still produce a reason string', async () => {
  const h = harness({ sms: { success: false, error: 'bad number', code: 21211, userMessage: 'Invalid phone number' } });
  await run(h, () => svc._escalateAlert(ALERT, POLICY));
  const r = h.rows.find(x => x.channel === 'sms');
  assert.equal(r.status, 'failed');
  assert.match(r.error_message, /Invalid phone number.*bad number.*21211/);
  assert.equal(describeSendError(undefined).length > 0, true);
  assert.equal(describeSendError({}).length > 0, true);
});

test('skipped SMS (no phone / not configured) records a reason and is not retried', async () => {
  for (const [emp, ready, re] of [[{ ...EMP, phone: null }, true, /no phone/], [EMP, false, /not configured/]]) {
    const h = harness({ employees: [emp], ready });
    await run(h, async () => {
      await svc._escalateAlert(ALERT, POLICY);
      const r = h.rows.find(x => x.channel === 'sms');
      assert.equal(r.status, 'failed');
      assert.match(r.error_message, re);
      assert.equal(h.calls.sms.length, 0);
      for (const x of h.rows) x.age_minutes = 999;
      svc._stepClaims.clear();
      await svc._escalateAlert(ALERT, POLICY);
      assert.equal(h.rows.filter(x => x.channel === 'sms').length, 1);
    });
  }
});

test('websocket not delivered (employee offline) is a deliberate skip, not retried', async () => {
  const h = harness({ ws: false });
  await run(h, async () => {
    await svc._escalateAlert(ALERT, POLICY);
    const r = h.rows.find(x => x.channel === 'websocket');
    assert.equal(r.status, 'failed');
    assert.match(r.error_message, /^skipped: .*not delivered/);
    for (const x of h.rows) x.age_minutes = 999;
    svc._stepClaims.clear();
    await svc._escalateAlert(ALERT, POLICY);
    assert.equal(h.calls.ws.length, 1);
    assert.equal(h.rows.filter(x => x.channel === 'websocket').length, 1);
  });
});

test('a sent row suppresses re-send; failed rows retry only after 10 min, max 3 attempts', async () => {
  const h = harness({ email: new Error('ses down') });
  const only = { ...POLICY, escalation_steps: [{ ...STEP, notify_sms: false, notify_websocket: false }] };
  await run(h, async () => {
    await svc._escalateAlert(ALERT, only);                 // attempt 1
    assert.equal(h.calls.email.length, 1);
    svc._stepClaims.clear();
    await svc._escalateAlert(ALERT, only);                 // 0 min later: waits
    assert.equal(h.calls.email.length, 1);
    h.rows.forEach(r => { r.age_minutes = 9.9; });
    await svc._escalateAlert(ALERT, only);
    assert.equal(h.calls.email.length, 1);
    h.rows.forEach(r => { r.age_minutes = 10; });
    await svc._escalateAlert(ALERT, only);                 // attempt 2
    assert.equal(h.calls.email.length, 2);
    h.rows.forEach(r => { r.age_minutes = 11; });
    svc._stepClaims.clear();
    await svc._escalateAlert(ALERT, only);                 // attempt 3
    assert.equal(h.calls.email.length, MAX_SEND_ATTEMPTS);
    h.rows.forEach(r => { r.age_minutes = 999; });
    svc._stepClaims.clear();
    const warns = []; const w = console.warn; console.warn = (m) => warns.push(m);
    assert.equal(await svc._escalateAlert(ALERT, only), false); // gives up
    await svc._escalateAlert(ALERT, only);
    console.warn = w;
    assert.equal(h.calls.email.length, MAX_SEND_ATTEMPTS);
    assert.equal(warns.filter(m => /giving up/.test(m)).length, 1);
  });
  // a later success is final
  const h2 = harness();
  const only2 = { ...only };
  await run(h2, async () => {
    await svc._escalateAlert(ALERT, only2);
    h2.rows.forEach(r => { r.age_minutes = 999; });
    svc._stepClaims.clear();
    await svc._escalateAlert(ALERT, only2);
    assert.equal(h2.calls.email.length, 1);
  });
});

test('retry works through the in-process memo once its window passes', () => {
  svc._claimStep(9, 1, 1000);
  assert.equal(svc._stepRecentlyClaimed(9, 1, 1000 + 9 * 60 * 1000), true);
  assert.equal(svc._stepRecentlyClaimed(9, 1, 1000 + 10 * 60 * 1000), false);
});

test('one failing channel retries alone: sent channels are not re-sent', async () => {
  const h = harness({ email: new Error('x') });
  await run(h, async () => {
    await svc._escalateAlert(ALERT, POLICY);
    h.rows.forEach(r => { r.age_minutes = 15; });
    svc._stepClaims.clear();
    await svc._escalateAlert(ALERT, POLICY);
  });
  assert.equal(h.calls.email.length, 2);
  assert.equal(h.calls.sms.length, 1);
  assert.equal(h.calls.ws.length, 1);
});

test('never throws out of the loop even if a sender throws synchronously', async () => {
  const h = harness();
  svc._senders.websocketService.broadcastToEmployee = () => { throw new Error('sync boom'); };
  const r = await run(h, () => svc._escalateAlert(ALERT, POLICY));
  assert.equal(r, true);
  assert.equal(h.rows.find(x => x.channel === 'websocket').status, 'failed');
});

import { readFileSync as _readSrc } from 'node:fs';
test('escalation email uses the SES sender configured for every other email (SES_FROM_EMAIL)', () => {
  const src = _readSrc(new URL('./alertEscalationService.js', import.meta.url), 'utf8');
  assert.match(src, /process\.env\.SES_FROM_EMAIL/);
  assert.match(src, /SES_FROM_NAME/);
});

test('escalation email dashboard link lands on the employee dashboard, not the landing page', async () => {
  const saved = process.env.FRONTEND_URL;
  try {
    // FRONTEND_URL is the site ORIGIN: the bare origin renders the marketing landing page
    // (src/utils/routing.ts maps '/' to 'home'); the employee dashboard lives at /employee.
    delete process.env.FRONTEND_URL;
    const h = harness();
    await run(h, () => svc._escalateAlert(ALERT, POLICY));
    assert.equal(h.calls.email.length, 1);
    assert.ok(h.calls.email[0].html.includes('href="https://romerotechsolutions.com/employee"'), h.calls.email[0].html);
    assert.ok(h.calls.email[0].text.includes('Dashboard: https://romerotechsolutions.com/employee'), h.calls.email[0].text);
    assert.ok(!h.calls.email[0].html.includes('href="https://romerotechsolutions.com"'));

    // A configured origin (even with a trailing slash) gets exactly one /employee suffix.
    process.env.FRONTEND_URL = 'https://romerotechsolutions.com/';
    const h2 = harness();
    await run(h2, () => svc._escalateAlert(ALERT, POLICY));
    assert.ok(h2.calls.email[0].html.includes('href="https://romerotechsolutions.com/employee"'), h2.calls.email[0].html);
  } finally {
    if (saved === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = saved;
  }
});
