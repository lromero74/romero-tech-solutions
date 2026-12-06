import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEscalationPolicyHandlers, presentPolicy } from './escalationPolicyHandlers.js';

const R_MANAGER = '11111111-1111-4111-8111-111111111111';
const R_EXEC = '22222222-2222-4222-8222-222222222222';
const ROLES = [{ id: R_MANAGER, name: 'manager' }, { id: R_EXEC, name: 'executive' }];
const mkRes = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const step = (o = {}) => ({ order: 1, wait_minutes: 0, escalate_to_roles: ['manager'], notify_email: true, notify_sms: false, notify_websocket: false, ...o });
const base = (o = {}) => ({ policy_name: ' P1 ', trigger_after_minutes: 30, trigger_severity: ['critical', 'high'], escalation_steps: [step()], ...o });
const mk = (resultRows) => {
  const calls = [];
  const query = async (sql, params) => {
    calls.push({ sql, params });
    if (/FROM roles/.test(sql)) return { rows: ROLES };
    return { rows: resultRows ?? [{ id: 1, policy_name: 'P1', severity_levels: ['critical'], escalation_steps: '[]' }] };
  };
  return { h: buildEscalationPolicyHandlers({ query }), calls };
};
const writes = (calls) => calls.filter(c => !/FROM roles/.test(c.sql));

test('create: valid body stores normalised steps + derived legacy columns, parameterised', async () => {
  const { h, calls } = mk();
  const res = mkRes();
  await h.create({ body: base({ escalation_steps: [step(), step({ order: 2, wait_minutes: 20, escalate_to_roles: ['executive'], notify_email: false, notify_sms: true })] }), user: { id: 'u1' } }, res);
  assert.equal(res.code, 201);
  const w = writes(calls)[0];
  assert.match(w.sql, /INSERT INTO alert_escalation_policies/);
  assert.match(w.sql, /\$\d+::jsonb/);
  assert.doesNotMatch(w.sql, /P1|critical/); // values only via params
  assert.ok(w.params.includes('P1'));
  assert.ok(w.params.some(p => Array.isArray(p) && p.join() === [R_MANAGER, R_EXEC].join()));
  const steps = JSON.parse(w.params.find(p => typeof p === 'string' && p.startsWith('[')));
  assert.deepEqual(steps.map(s => s.order), [1, 2]);
  assert.equal(res.body.data.trigger_severity.length, 1);
});

for (const [name, mutate, re] of [
  ['too many steps', (b) => { b.escalation_steps = Array.from({ length: 11 }, (_, i) => step({ order: i + 1 })); }, /at most 10/],
  ['duplicate order', (b) => { b.escalation_steps = [step(), step()]; }, /unique and increasing/],
  ['unknown role', (b) => { b.escalation_steps = [step({ escalate_to_roles: ['ghost'] })]; }, /unknown role/],
  ['no channel', (b) => { b.escalation_steps = [step({ notify_email: false })]; }, /at least one notification channel/],
  ['wait out of range', (b) => { b.escalation_steps = [step(), step({ order: 2, wait_minutes: 10081 })]; }, /wait_minutes/],
  ['missing steps', (b) => { delete b.escalation_steps; }, /escalation_steps is required/],
  ['bad name', (b) => { b.policy_name = '   '; }, /policy_name/],
  ['bad trigger', (b) => { b.trigger_after_minutes = '30; DROP'; }, /trigger_after_minutes/],
  ['bad severity', (b) => { b.trigger_severity = ["x'--"]; }, /trigger_severity/],
]) {
  test(`create rejects ${name} with 400 and no write`, async () => {
    const { h, calls } = mk();
    const body = base(); mutate(body);
    const res = mkRes();
    await h.create({ body, user: { id: 'u1' } }, res);
    assert.equal(res.code, 400);
    assert.match(res.body.errors.join('|'), re);
    assert.equal(writes(calls).length, 0);
  });
}

test('update: validates steps, only whitelisted columns reach SQL, 404 and bad id handled', async () => {
  const { h, calls } = mk();
  let res = mkRes();
  await h.update({ params: { id: '1' }, body: { escalation_steps: [step({ escalate_to_roles: ['ghost'] })] } }, res);
  assert.equal(res.code, 400);
  assert.equal(writes(calls).length, 0);

  res = mkRes();
  await h.update({ params: { id: '1' }, body: { enabled: false, 'enabled = true, id': 1, '; DROP TABLE x': 1, escalation_steps: [step()] } }, res);
  assert.equal(res.code, 200);
  const w = writes(calls)[0];
  assert.match(w.sql, /UPDATE alert_escalation_policies SET/);
  assert.doesNotMatch(w.sql, /DROP|enabled = true/);

  res = mkRes(); await h.update({ params: { id: 'abc' }, body: { enabled: true } }, res);
  assert.equal(res.code, 400);
  res = mkRes(); await h.update({ params: { id: '1' }, body: {} }, res);
  assert.equal(res.code, 400);
  const none = mk([]);
  res = mkRes(); await none.h.update({ params: { id: '9' }, body: { enabled: true } }, res);
  assert.equal(res.code, 404);
});

test('list returns normalised steps and trigger_severity; presentPolicy tolerates garbage', async () => {
  const rows = [{ id: 1, severity_levels: ['high'], escalation_steps: JSON.stringify([step()]) }, { id: 2, severity_levels: null, escalation_steps: null }];
  const { h } = mk(rows);
  const res = mkRes(); await h.list({}, res);
  assert.equal(res.body.data[0].escalation_steps.length, 1);
  assert.deepEqual(res.body.data[0].trigger_severity, ['high']);
  assert.deepEqual(presentPolicy(rows[1]).escalation_steps, []);
});

test('db errors: 23505 gives 409, others 500 without leaking', async () => {
  const dup = buildEscalationPolicyHandlers({ query: async (sql) => { if (/FROM roles/.test(sql)) return { rows: ROLES }; const e = new Error('dup secret'); e.code = '23505'; throw e; } });
  let res = mkRes(); await dup.create({ body: base(), user: {} }, res);
  assert.equal(res.code, 409);
  const boom = buildEscalationPolicyHandlers({ query: async () => { throw new Error('secret detail'); } });
  const o = console.error; console.error = () => {};
  try { res = mkRes(); await boom.list({}, res); } finally { console.error = o; }
  assert.equal(res.code, 500);
  assert.doesNotMatch(JSON.stringify(res.body), /secret/);
});
