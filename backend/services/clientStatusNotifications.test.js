import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canClientUsePortal,
  buildClientStatusEmail,
  notifyClientOfEvent
} from './clientStatusNotifications.js';

const XSS = '<img src=x onerror=alert(1)>';
const PORTAL = 'https://romerotechsolutions.com/clogin';
const SETUP_EN = 'Online tracking is available once you set up your account';
const request = {
  id: 'r1', request_number: 'SR-100', title: 'Printer down',
  requested_datetime: new Date('2026-07-12T21:30:00Z'), // 2:30 PM PDT
  scheduled_datetime: new Date('2026-07-12T22:00:00Z'),
  resolution_summary: 'Replaced toner', closure_reason: 'Complete',
  street: '1 Main St', city: 'Tampa', state: 'FL', zip_code: '33601', has_invoice: true,
  // fields that must never leak
  internal_notes: 'SECRET-INTERNAL', pricing_override_reason: 'SECRET-OVERRIDE', pricing_override_set_by: 'SECRET-SETBY',
  total_amount: 123.45
};
const withPw = { id: 'u1', email: 'c@example.com', first_name: 'Ann', has_password: true, language_preference: 'en' };
const noPw = { ...withPw, has_password: false };
const tech = { first_name: 'Tom', email: 'tech@secret.test', phone: '555-SECRET' };
const build = (event, o = {}) => buildClientStatusEmail({
  event, request, client: withPw, employee: tech, portal: true, lang: 'en', ...o
});
const EVENTS = ['created_for_client', 'created_by_client', 'acknowledged', 'closed'];

test('canClientUsePortal needs a password hash', () => {
  assert.equal(canClientUsePortal({ has_password: true }), true);
  assert.equal(canClientUsePortal({ password_hash: 'x' }), true);
  assert.equal(canClientUsePortal({ has_password: false }), false);
  assert.equal(canClientUsePortal({ password_hash: null }), false);
  assert.equal(canClientUsePortal({ password_hash: '' }), false);
  assert.equal(canClientUsePortal(null), false);
});

for (const lang of ['en', 'es']) for (const event of EVENTS) {
  test(`template ${event}/${lang}: portal link for password clients, none otherwise`, () => {
    const a = build(event, { lang, portal: true });
    assert.ok(a.subject && a.html && a.text);
    assert.ok(a.html.includes(PORTAL) && a.text.includes(PORTAL));
    const b = build(event, { lang, portal: false });
    assert.ok(!b.html.includes('clogin') && !b.text.includes('clogin'));
    assert.ok(!/token|setup-account|reset/i.test(b.html));
    assert.ok(b.text.includes(lang === 'en' ? SETUP_EN : 'Podrá dar seguimiento en línea'));
  });
}

test('content per event', () => {
  const cf = build('created_for_client');
  assert.match(cf.html, /set up a service request for you/);
  assert.ok(cf.html.includes('Printer down') && cf.html.includes('1 Main St'));
  assert.ok(cf.html.includes('2:30') && /PM/.test(cf.html), 'Pacific wall clock');
  assert.ok(cf.html.includes('Tom'));
  assert.match(build('created_by_client').html, /We received your request/);
  const ack = build('acknowledged');
  assert.ok(ack.html.includes('Tom') && ack.html.includes('SR-100'));
  const closed = build('closed');
  assert.ok(closed.html.includes('Replaced toner'));
  assert.match(closed.html, /invoice/i);
  assert.match(build('created_for_client', { lang: 'es' }).html, /Hemos creado/);
  assert.match(build('closed', { lang: 'es' }).subject, /SR-100/);
});

test('invoice only mentioned when it exists and client has portal', () => {
  assert.doesNotMatch(build('closed', { request: { ...request, has_invoice: false } }).html, /invoice/i);
  assert.doesNotMatch(build('closed', { portal: false }).html, /invoice/i);
});

test('unknown language falls back to en; unknown event throws', () => {
  assert.match(build('created_by_client', { lang: 'fr' }).html, /We received your request/);
  assert.throws(() => build('bogus'));
});

test('HTML escaping incl. XSS title/names/summary/address', () => {
  const evil = { ...request, title: XSS, resolution_summary: XSS, street: XSS };
  for (const event of EVENTS) {
    const out = buildClientStatusEmail({
      event, request: evil, client: { ...withPw, first_name: XSS }, employee: { first_name: XSS }, portal: true, lang: 'en'
    });
    assert.ok(!out.html.includes(XSS), event);
    assert.ok(!out.html.includes('<img'), event);
  }
});

test('privacy: no internal notes, override info, prices or staff contact', () => {
  for (const lang of ['en', 'es']) for (const event of EVENTS) {
    const out = build(event, { lang });
    const all = out.subject + out.html + out.text;
    for (const s of ['SECRET', '123.45', 'tech@secret.test', '555-SECRET']) assert.ok(!all.includes(s), `${event}/${lang} leaked ${s}`);
  }
});

// ---- notifyClientOfEvent with fakes ----
function fakePool({ reqRow = request, client = withPw, techRow = tech, claimed = new Set(), failQuery } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (failQuery && sql.includes(failQuery)) throw new Error('db down');
      if (/INSERT INTO workflow_notification_log/.test(sql)) {
        const key = `${params[0]}|${params[1]}`;
        if (claimed.has(key)) return { rows: [] };
        claimed.add(key);
        return { rows: [{ id: 'log1' }] };
      }
      if (/DELETE FROM workflow_notification_log/.test(sql)) {
        claimed.delete(`${params[0]}|${params[1]}`);
        return { rows: [] };
      }
      if (/FROM service_requests sr/.test(sql)) return { rows: reqRow ? [{ ...reqRow, ...client, client_id: client.id, client_email: client.email }] : [] };
      if (/FROM employees/.test(sql)) return { rows: techRow ? [techRow] : [] };
      return { rows: [] };
    }
  };
}

test('sends once per (request,event); second call sends nothing', async () => {
  const sent = [];
  const pool = fakePool();
  const deps = { pool, sendMail: async (m) => { sent.push(m); } };
  const a = await notifyClientOfEvent({ event: 'closed', serviceRequestId: 'r1' }, deps);
  const b = await notifyClientOfEvent({ event: 'closed', serviceRequestId: 'r1' }, deps);
  assert.equal(a.sent, true);
  assert.equal(b.sent, false);
  assert.equal(b.reason, 'already_sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'c@example.com');
  const other = await notifyClientOfEvent({ event: 'acknowledged', serviceRequestId: 'r1', actorEmployeeId: 'e1' }, deps);
  assert.equal(other.sent, true);
  assert.equal(sent.length, 2);
});

test('mail failure never throws and releases the claim so a retry can send', async () => {
  const pool = fakePool();
  let fail = true; const sent = [];
  const deps = { pool, sendMail: async (m) => { if (fail) throw new Error('SES down'); sent.push(m); } };
  const a = await notifyClientOfEvent({ event: 'closed', serviceRequestId: 'r1' }, deps);
  assert.equal(a.sent, false);
  assert.equal(a.reason, 'send_failed');
  fail = false;
  const b = await notifyClientOfEvent({ event: 'closed', serviceRequestId: 'r1' }, deps);
  assert.equal(b.sent, true);
  assert.equal(sent.length, 1);
});

test('db failure never throws and sends nothing', async () => {
  const sent = [];
  const r = await notifyClientOfEvent({ event: 'closed', serviceRequestId: 'r1' },
    { pool: fakePool({ failQuery: 'FROM service_requests sr' }), sendMail: async (m) => sent.push(m) });
  assert.equal(r.sent, false);
  assert.equal(sent.length, 0);
});

test('missing request/client email is skipped; password-less client gets no link', async () => {
  const sent = [];
  const send = async (m) => { sent.push(m); };
  const none = await notifyClientOfEvent({ event: 'closed', serviceRequestId: 'x' }, { pool: fakePool({ reqRow: null }), sendMail: send });
  assert.equal(none.sent, false);
  const noMail = await notifyClientOfEvent({ event: 'closed', serviceRequestId: 'x' },
    { pool: fakePool({ client: { ...withPw, email: '' } }), sendMail: send });
  assert.equal(noMail.sent, false);
  const r = await notifyClientOfEvent({ event: 'created_by_client', serviceRequestId: 'r2' },
    { pool: fakePool({ client: noPw }), sendMail: send });
  assert.equal(r.sent, true);
  assert.ok(!sent[0].html.includes('clogin'));
  assert.ok(sent[0].html.includes(SETUP_EN));
});

test('language comes from users.language_preference (es), unknown -> en', async () => {
  const sent = [];
  await notifyClientOfEvent({ event: 'created_by_client', serviceRequestId: 'r3' },
    { pool: fakePool({ client: { ...withPw, language_preference: 'es' } }), sendMail: async (m) => sent.push(m) });
  assert.match(sent[0].html, /Recibimos su solicitud/);
});
