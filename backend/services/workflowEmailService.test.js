import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  _setTransporterForTests,
  sendServiceRequestAcknowledgedClientEmail,
  sendServiceRequestStartedClientEmail,
  sendServiceRequestClosedClientEmail,
  sendServiceRequestCancelledClientEmail,
  sendServiceRequestAcknowledgmentEmail,
  sendClientStatusMail
} from './workflowEmailService.js';

const XSS = '<img src=x onerror=alert(1)>';
const sent = [];
_setTransporterForTests({ sendMail: async (m) => { sent.push(m); return {}; } });
const sr = { requestNumber: 'SR-1', title: XSS, description: XSS, closeReason: XSS, cancelReason: XSS, clientName: XSS };
const client = { email: 'c@example.com', firstName: XSS };
const emp = { firstName: XSS, lastName: XSS };

test('client-facing workflow emails escape title/names/reasons', async () => {
  sent.length = 0;
  await sendServiceRequestAcknowledgedClientEmail({ serviceRequestData: sr, client, employee: emp });
  await sendServiceRequestStartedClientEmail({ serviceRequestData: sr, client, employee: emp });
  await sendServiceRequestClosedClientEmail({ serviceRequestData: sr, client });
  await sendServiceRequestCancelledClientEmail({ serviceRequestData: sr, client, cancelledBy: XSS });
  assert.equal(sent.length, 4);
  for (const m of sent) {
    assert.ok(!m.html.includes(XSS), `raw XSS in ${m.subject}`);
    assert.ok(m.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  }
});

test('staff acknowledgment email escapes title/description/client name', async () => {
  sent.length = 0;
  await sendServiceRequestAcknowledgmentEmail({
    serviceRequestData: sr, employee: { firstName: XSS, email: 'e@example.com' }, acknowledgeToken: 't'
  });
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].html.includes(XSS));
});

test('sendClientStatusMail sends html+text to the client', async () => {
  sent.length = 0;
  await sendClientStatusMail({ to: 'a@b.c', subject: 's', html: '<p>h</p>', text: 't' });
  assert.equal(sent[0].to, 'a@b.c');
  assert.equal(sent[0].text, 't');
});
