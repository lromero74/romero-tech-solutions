import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHandlers, ROUTE_TABLE } from './alertRules.js';
import * as realSvc from '../../services/alertRuleSettings.js';

const mkRes = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const mk = (rows = [], svc = {}) => buildHandlers({ getPool: async () => ({ query: async () => ({ rows }) }), svc: { ...realSvc, ...svc } });
const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };

test('route table RBAC: view to read, manage.alert_rules.enable to write', () => {
  assert.deepEqual(ROUTE_TABLE.map(r => r.slice(0, 3)), [
    ['get', '/settings', 'view.alert_incidents.enable'],
    ['put', '/settings', 'manage.alert_rules.enable'],
    ['get', '/statistical', 'view.alert_incidents.enable'],
    ['put', '/statistical', 'manage.alert_rules.enable'],
    ['get', '/escalation', 'view.alert_incidents.enable'],
    ['put', '/escalation', 'manage.alert_rules.enable'],
  ]);
});

test('GET returns stored settings, defaults when no row', async () => {
  let res = mkRes(); await mk([]).getSettings({}, res);
  assert.deepEqual(res.body, { success: true, data: { backupEnabled: true, certificateEnabled: true, offlineEnabled: true } });
  res = mkRes(); await mk([{ setting_value: { backupEnabled: false, certificateEnabled: true } }]).getSettings({}, res);
  assert.equal(res.body.data.backupEnabled, false);
});

test('PUT rejects invalid bodies with 400 and never touches the DB', async () => {
  let queried = 0;
  const h = buildHandlers({ getPool: async () => ({ query: async () => { queried++; return { rows: [] }; } }), svc: realSvc });
  for (const body of [undefined, {}, { backupEnabled: 'true', certificateEnabled: true }, { backupEnabled: true, certificateEnabled: true, x: 1 }]) {
    const res = mkRes(); await h.putSettings({ body }, res);
    assert.equal(res.code, 400); assert.equal(res.body.code, 'INVALID_SETTINGS');
  }
  assert.equal(queried, 0);
});

test('PUT with valid body saves and returns it; service errors give 500 without leaking', async () => {
  const body = { backupEnabled: false, certificateEnabled: true };
  const h = mk([{ setting_value: body }]);
  let res = mkRes(); await h.putSettings({ body }, res);
  assert.equal(res.code, 200); assert.deepEqual(res.body.data, body);
  const boom = mk([], { saveSettings: async () => { throw new Error('secret detail'); } });
  res = mkRes(); await quiet(() => boom.putSettings({ body }, res));
  assert.equal(res.code, 500); assert.doesNotMatch(JSON.stringify(res.body), /secret/);
});

test('statistical GET returns defaults when no row; PUT validates (400, no DB) and saves in-range values', async () => {
  let res = mkRes(); await mk([]).getStatSettings({}, res);
  assert.deepEqual(res.body.data, { enabled: true, sigmaWarn: 3, sigmaCritical: 4, sustainedMinutes: 15, clientVisible: false });
  let queried = 0;
  const h = buildHandlers({ getPool: async () => ({ query: async () => { queried++; return { rows: [] }; } }), svc: realSvc });
  for (const body of [undefined, {}, { enabled: true, sigmaWarn: 2.9, sigmaCritical: 4 }, { enabled: true, sigmaWarn: 3, sigmaCritical: 9 },
    { enabled: true, sigmaWarn: 5, sigmaCritical: 4 }, { enabled: 'yes', sigmaWarn: 3, sigmaCritical: 4 }, { enabled: true, sigmaWarn: '3', sigmaCritical: 4 },
    { enabled: true, sigmaWarn: 3, sigmaCritical: 4, clientVisible: true }]) {
    res = mkRes(); await h.putStatSettings({ body }, res);
    assert.equal(res.code, 400, JSON.stringify(body)); assert.equal(res.body.code, 'INVALID_SETTINGS');
  }
  assert.equal(queried, 0);
  const body = { enabled: false, sigmaWarn: 3.5, sigmaCritical: 5 };
  const ok = mk([{ setting_value: { ...body, sustainedMinutes: 15, clientVisible: false } }]);
  res = mkRes(); await ok.putStatSettings({ body }, res);
  assert.equal(res.code, 200); assert.equal(res.body.data.enabled, false); assert.equal(res.body.data.sigmaWarn, 3.5);
});

test('escalation switch: GET defaults OFF (no row / garbage row); PUT validates (400, no DB) and saves', async () => {
  let res = mkRes(); await mk([]).getEscalationSettings({}, res);
  assert.deepEqual(res.body.data, { enabled: false });
  res = mkRes(); await mk([{ setting_value: { enabled: 'yes' } }]).getEscalationSettings({}, res);
  assert.deepEqual(res.body.data, { enabled: false });
  let queried = 0;
  const h = buildHandlers({ getPool: async () => ({ query: async () => { queried++; return { rows: [] }; } }), svc: realSvc });
  for (const body of [undefined, {}, { enabled: 'true' }, { enabled: true, extra: 1 }, [true]]) {
    res = mkRes(); await h.putEscalationSettings({ body }, res);
    assert.equal(res.code, 400, JSON.stringify(body)); assert.equal(res.body.code, 'INVALID_SETTINGS');
  }
  assert.equal(queried, 0);
  const ok = mk([{ setting_value: { enabled: true } }]);
  res = mkRes(); await ok.putEscalationSettings({ body: { enabled: true } }, res);
  assert.equal(res.code, 200); assert.deepEqual(res.body.data, { enabled: true });
});
