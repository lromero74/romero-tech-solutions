// Regression: "TypeError: steps is not iterable" every 5 minutes (2026-12-06).
// alert_escalation_policies has no escalation_steps column (migration 048), so
// policy.escalation_steps was undefined for every policy and
// _determineEscalationStep spread it. Steps are now normalised in one helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertEscalationService as svc, normalizeEscalationSteps } from './alertEscalationService.js';

const STEPS = [
  { order: 1, wait_minutes: 0, escalate_to_roles: ['admin'], notify_email: true },
  { order: 2, wait_minutes: 30, escalate_to_roles: ['executive'] },
];

test('normalize: array, JSON string and invalid shapes', () => {
  assert.equal(normalizeEscalationSteps(STEPS).length, 2);
  assert.equal(normalizeEscalationSteps(JSON.stringify(STEPS)).length, 2);
  for (const bad of [null, undefined, {}, [], 'garbage{', '', 42, '{"a":1}', [null, 'x', { order: 1 }, { order: 'a', escalate_to_roles: ['r'] }]]) {
    assert.deepEqual(normalizeEscalationSteps(bad), [], String(bad));
  }
  assert.equal(normalizeEscalationSteps([{ order: 1, escalate_to_roles: ['a'] }])[0].wait_minutes, 0);
});

test('_determineEscalationStep never throws on any steps shape', () => {
  for (const bad of [null, undefined, {}, [], 'garbage', 5]) {
    assert.equal(svc._determineEscalationStep(bad, 120, 30), null);
  }
  assert.equal(svc._determineEscalationStep(STEPS, 120, 30).order, 2);
  assert.equal(svc._determineEscalationStep(JSON.stringify(STEPS), 120, 30).order, 2);
  assert.equal(svc._determineEscalationStep(STEPS, 10, 30), null);
});

function captureWarn(fn) {
  const warns = [];
  const origWarn = console.warn, origLog = console.log, origErr = console.error;
  console.warn = (...a) => warns.push(a.join(' '));
  console.log = () => {};
  console.error = () => {};
  return Promise.resolve(fn()).then(
    r => { Object.assign(console, { warn: origWarn, log: origLog, error: origErr }); return { r, warns }; },
    e => { Object.assign(console, { warn: origWarn, log: origLog, error: origErr }); throw e; });
}

test('_escalateAlert: no usable steps skips, warns once per alert', async () => {
  svc._warnedNoSteps.clear();
  const policy = { id: 7, policy_name: 'P', trigger_after_minutes: 30, escalation_steps: undefined };
  const alert = { id: 368384, alert_title: 'Certificate Expiry', minutes_unacknowledged: 500 };
  const { r, warns } = await captureWarn(async () => [
    await svc._escalateAlert(alert, policy),
    await svc._escalateAlert(alert, policy),
    await svc._escalateAlert(alert, policy),
  ]);
  assert.deepEqual(r, [false, false, false]);
  assert.equal(warns.length, 1);
});

test('_processPolicyEscalations: stepless policy warns once and never queries alerts', async () => {
  svc._warnedNoSteps.clear();
  let queried = 0;
  const orig = svc._findAlertsNeedingEscalation;
  svc._findAlertsNeedingEscalation = async () => { queried++; return []; };
  try {
    const policy = { id: 9, policy_name: 'Q', escalation_steps: null };
    const { r, warns } = await captureWarn(async () => {
      await svc._processPolicyEscalations(policy);
      return svc._processPolicyEscalations(policy);
    });
    assert.deepEqual(r, { checked: 0, escalated: 0 });
    assert.equal(warns.length, 1);
    assert.equal(queried, 0);
  } finally { svc._findAlertsNeedingEscalation = orig; }
});

test('loop continues past a broken alert', async () => {
  svc._warnedNoSteps.clear();
  const origFind = svc._findAlertsNeedingEscalation, origW = svc._wasStepAlreadyExecuted, origE = svc._findEmployeesWithRoles;
  svc._findAlertsNeedingEscalation = async () => [
    { id: 1, alert_title: 'bad', minutes_unacknowledged: 'x' },
    { id: 2, alert_title: 'good', minutes_unacknowledged: 500 },
  ];
  svc._wasStepAlreadyExecuted = async (id) => { if (id === 1) throw new Error('boom'); return false; };
  svc._findEmployeesWithRoles = async () => [];
  try {
    const policy = { id: 3, policy_name: 'R', trigger_after_minutes: 30, escalation_steps: JSON.stringify(STEPS) };
    const calls = [];
    const origEsc = svc._escalateAlert.bind(svc);
    svc._escalateAlert = async (a, p) => { calls.push(a.id); return origEsc(a, p); };
    const { r } = await captureWarn(() => svc._processPolicyEscalations(policy));
    delete svc._escalateAlert;
    assert.deepEqual(calls, [1, 2]);
    assert.equal(r.checked, 2);
  } finally {
    delete svc._escalateAlert;
    Object.assign(svc, { _findAlertsNeedingEscalation: origFind, _wasStepAlreadyExecuted: origW, _findEmployeesWithRoles: origE });
  }
});
