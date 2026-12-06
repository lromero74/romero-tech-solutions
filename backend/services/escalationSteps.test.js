import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateEscalationSteps, normalizeEscalationSteps, MAX_ESCALATION_STEPS } from './escalationSteps.js';

const ROLES = ['admin', 'manager', 'executive'];
const S = (o = {}) => ({ order: 1, wait_minutes: 0, escalate_to_roles: ['manager'], notify_email: true, notify_sms: false, notify_websocket: false, ...o });
const errs = (input) => { const r = validateEscalationSteps(input, ROLES); assert.equal(r.ok, false, JSON.stringify(input)); return r.errors.join('|'); };

test('validate: valid chain is whitelisted, deduped and renumbered; step 1 wait forced to 0', () => {
  const r = validateEscalationSteps([
    S({ wait_minutes: 45, evil: '<script>', escalate_to_roles: ['manager', 'manager'] }),
    S({ order: 5, wait_minutes: 30, escalate_to_roles: ['executive'], notify_email: false, notify_sms: true }),
  ], ROLES);
  assert.equal(r.ok, true);
  assert.deepEqual(r.steps, [
    { order: 1, wait_minutes: 0, escalate_to_roles: ['manager'], notify_email: true, notify_sms: false, notify_websocket: false },
    { order: 2, wait_minutes: 30, escalate_to_roles: ['executive'], notify_email: false, notify_sms: true, notify_websocket: false },
  ]);
});

test('validate: rejects garbage, too many steps, duplicate/non-increasing order', () => {
  for (const bad of [null, undefined, {}, 'x', 5]) assert.match(errs(bad), /must be an array/);
  assert.match(errs([]), /at least one step/);
  assert.match(errs(Array.from({ length: MAX_ESCALATION_STEPS + 1 }, (_, i) => S({ order: i + 1 }))), /at most 10/);
  assert.equal(validateEscalationSteps(Array.from({ length: 10 }, (_, i) => S({ order: i + 1 })), ROLES).ok, true);
  assert.match(errs([S(), S({ order: 1 })]), /unique and increasing/);
  assert.match(errs([S({ order: 2 }), S({ order: 1 })]), /unique and increasing/);
  assert.match(errs([S({ order: 0 })]), /order must be a positive integer/);
  assert.match(errs([null, 'x']), /must be an object/);
});

test('validate: unknown role, empty roles, no channel, non-boolean channel, wait out of range', () => {
  assert.match(errs([S({ escalate_to_roles: ['root'] })]), /unknown role/);
  assert.match(errs([S({ escalate_to_roles: ["x'; DROP TABLE roles;--"] })]), /unknown role/);
  assert.match(errs([S({ escalate_to_roles: [] })]), /non-empty array/);
  assert.match(errs([S({ escalate_to_roles: [1] })]), /non-empty array/);
  assert.match(errs([S({ notify_email: false })]), /at least one notification channel/);
  assert.match(errs([S({ notify_sms: 'true' })]), /notify_sms must be a boolean/);
  for (const w of [-1, 10081, 1.5, '30', NaN, null, undefined]) {
    assert.match(errs([S(), S({ order: 2, wait_minutes: w })]), /wait_minutes/, String(w));
  }
  assert.equal(validateEscalationSteps([S(), S({ order: 2, wait_minutes: 10080 })], ROLES).ok, true);
});

test('normalize: carries strict booleans, clamps wait, drops invalid', () => {
  const n = normalizeEscalationSteps([{ order: 1, escalate_to_roles: ['a'], notify_email: 'yes', notify_sms: true, wait_minutes: 99999 }]);
  assert.equal(n[0].notify_email, false);
  assert.equal(n[0].notify_sms, true);
  assert.equal(n[0].notify_websocket, false);
  assert.equal(n[0].wait_minutes, 10080);
  assert.deepEqual(normalizeEscalationSteps('not json'), []);
});
