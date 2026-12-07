// Master switch (system_settings 'alert_escalation'): OFF => no policy/notification path; ON + steps => escalation runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertEscalationService as svc } from './alertEscalationService.js';
import { getEscalationSettings, resetEscalationSettingsCache } from './alertRuleSettings.js';

const STEPS = [
  { order: 1, wait_minutes: 0, escalate_to_roles: ['manager', 'executive'], notify_email: true, notify_sms: false, notify_websocket: false },
  { order: 2, wait_minutes: 30, escalate_to_roles: ['admin'], notify_email: false, notify_sms: true, notify_websocket: true },
];
const quiet = async (fn) => {
  const o = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, o); }
};
async function withStubs(stubs, fn) {
  const saved = {};
  for (const k of Object.keys(stubs)) { saved[k] = svc[k]; svc[k] = stubs[k]; }
  try { return await quiet(fn); } finally { for (const k of Object.keys(saved)) { svc[k] = saved[k]; } }
}

test('switch OFF: checkForEscalation touches no policies, alerts or notifications', async () => {
  const touched = [];
  const r = await withStubs({
    _escalationEnabled: async () => false,
    _getActivePolicies: async () => { touched.push('policies'); return []; },
    _findAlertsNeedingEscalation: async () => { touched.push('alerts'); return []; },
    _sendEscalationNotification: async () => { touched.push('send'); return 1; },
  }, () => svc.checkForEscalation());
  assert.deepEqual(r, { checked: 0, escalated: 0, disabled: true });
  assert.deepEqual(touched, []);
});

test('switch ON + steps: escalation looks up the step roles and sends with the step channels', async () => {
  const policy = { id: 5, policy_name: 'P', trigger_after_minutes: 30, severity_levels: ['critical'], escalation_steps: STEPS };
  const alert = { id: 77, alert_title: 'Disk', minutes_unacknowledged: 31 };
  const looked = []; const sent = [];
  const r = await withStubs({
    _escalationEnabled: async () => true,
    _getActivePolicies: async () => [policy],
    _findAlertsNeedingEscalation: async () => [alert],
    _loadStepDeliveryRows: async () => [],
    _findEmployeesWithRoles: async (roles) => { looked.push(roles); return [{ id: 'e1', email: 'a@x.test' }]; },
    _sendEscalationNotification: async (a, emp, step) => { sent.push({ order: step.order, email: step.notify_email, sms: step.notify_sms, ws: step.notify_websocket }); return 1; },
  }, () => svc.checkForEscalation());
  assert.deepEqual(r, { checked: 1, escalated: 1 });
  assert.deepEqual(looked, [['manager', 'executive']]);
  assert.deepEqual(sent, [{ order: 1, email: true, sms: false, ws: false }]);
  svc._stepClaims.clear();
});

test('switch ON + later time reaches step 2 (step 1 already executed) with its roles and channels', async () => {
  svc._stepClaims.clear();
  const policy = { id: 5, policy_name: 'P', trigger_after_minutes: 30, escalation_steps: STEPS };
  const looked = []; const sent = [];
  await withStubs({
    _loadStepDeliveryRows: async (alertId, order) => (order === 1 ? [{ recipient_id: 'e1', channel: 'email', status: 'sent', error_message: null, age_minutes: 40 }] : []),
    _findEmployeesWithRoles: async (roles) => { looked.push(roles); return [{ id: 'e1' }]; },
    _sendEscalationNotification: async (a, e, step) => { sent.push([step.order, step.notify_sms]); return 1; },
  }, () => svc._escalateAlert({ id: 1, alert_title: 't', minutes_unacknowledged: 75 }, policy));
  assert.deepEqual(looked, [['manager', 'executive'], ['admin']]);
  assert.deepEqual(sent, [[2, true]]);
  svc._stepClaims.clear();
});

test('getEscalationSettings fails CLOSED: no row, garbage, and read errors are OFF; stored true is ON', async () => {
  resetEscalationSettingsCache();
  await quiet(async () => {
    assert.deepEqual(await getEscalationSettings(async () => ({ rows: [] })), { enabled: false });
    resetEscalationSettingsCache();
    assert.deepEqual(await getEscalationSettings(async () => ({ rows: [{ setting_value: { enabled: 'true' } }] })), { enabled: false });
    resetEscalationSettingsCache();
    assert.deepEqual(await getEscalationSettings(async () => { throw new Error('db down'); }), { enabled: false });
    resetEscalationSettingsCache();
    assert.deepEqual(await getEscalationSettings(async () => ({ rows: [{ setting_value: { enabled: true } }] })), { enabled: true });
    resetEscalationSettingsCache();
  });
});
