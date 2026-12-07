import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHandlers, ROUTE_TABLE, validateIgnoreBody } from './certIgnores.js';

const A = '11111111-1111-4111-8111-111111111111';
const I = '22222222-2222-4222-8222-222222222222';
const mkRes = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const mk = (handler, reeval = async () => ({ severity: 'info' })) => {
  const calls = [];
  const pool = { query: async (text, params) => { calls.push({ text, params }); return handler(text, params); } };
  return { calls, h: buildHandlers({ getPool: async () => pool, reevaluate: reeval }) };
};

test('every route requires manage.alert_rules.enable', () => {
  assert.deepEqual(ROUTE_TABLE.map(r => [r[0], r[1], r[2]]), [
    ['get', '/', 'manage.alert_rules.enable'], ['post', '/', 'manage.alert_rules.enable'], ['delete', '/:id', 'manage.alert_rules.enable'],
  ]);
});
test('validation: types and lengths', () => {
  assert.equal(validateIgnoreBody({ serial_number: 'a', subject: 'b' }).ok, true);
  assert.equal(validateIgnoreBody({ serial_number: 5, subject: 'b' }).ok, false);
  assert.equal(validateIgnoreBody({ serial_number: 'a', subject: 'x'.repeat(501) }).ok, false);
  assert.equal(validateIgnoreBody({ serial_number: 'a', subject: 'b', reason: 'r'.repeat(501) }).ok, false);
  assert.equal(validateIgnoreBody({ serial_number: ' ', subject: 'b' }).ok, false);
  assert.equal(validateIgnoreBody(null).ok, false);
});
test('create rejects bad input with 400 and no DB access', async () => {
  const { h, calls } = mk(() => ({ rows: [] }));
  const res = mkRes(); await h.create({ params: { agentId: A }, body: { serial_number: { $ne: 1 }, subject: 'x' } }, res);
  assert.equal(res.code, 400); assert.equal(calls.length, 0);
  const r2 = mkRes(); await h.create({ params: { agentId: "1' OR '1'='1" }, body: { serial_number: 'a', subject: 'b' } }, r2);
  assert.equal(r2.code, 400); assert.equal(calls.length, 0);
});
test('create: unknown agent 404; ok -> parameterised insert, created_by, re-evaluates', async () => {
  let { h } = mk(() => ({ rows: [] }));
  let res = mkRes(); await h.create({ params: { agentId: A }, body: { serial_number: 'a', subject: 'b' }, user: { id: 'emp' } }, res);
  assert.equal(res.code, 404);
  let reevalArg = null;
  const m = mk((text) => ({ rows: text.startsWith('SELECT 1') ? [{}] : [{ id: I }] }), async (q, id) => { reevalArg = id; return { severity: 'info' }; });
  res = mkRes(); await m.h.create({ params: { agentId: A }, body: { serial_number: "a'; DROP TABLE x;--", subject: 'b', reason: 'r' }, user: { id: 'emp' } }, res);
  assert.equal(res.code, 201); assert.equal(reevalArg, A);
  const ins = m.calls.find(c => c.text.includes('INSERT'));
  assert.equal(ins.text.includes('DROP'), false);
  assert.deepEqual(ins.params, [A, "a'; DROP TABLE x;--", 'b', 'r', 'emp']);
});
test('remove: scoped to agent (tenant/device isolation), 404 when no match', async () => {
  let m = mk(() => ({ rows: [] }));
  let res = mkRes(); await m.h.remove({ params: { agentId: A, id: I } }, res);
  assert.equal(res.code, 404);
  assert.match(m.calls[0].text, /id = \$1 AND agent_device_id = \$2/); assert.deepEqual(m.calls[0].params, [I, A]);
  res = mkRes(); await m.h.remove({ params: { agentId: A, id: 'bad' } }, res); assert.equal(res.code, 400);
  m = mk(() => ({ rows: [{ id: I, serial_number: 's' }] }));
  res = mkRes(); await m.h.remove({ params: { agentId: A, id: I }, user: { id: 'e' } }, res);
  assert.equal(res.code, 200);
});
test('internal errors do not leak details', async () => {
  const { h } = mk(() => { throw new Error('secret'); });
  const res = mkRes(); await h.list({ params: { agentId: A } }, res);
  assert.equal(res.code, 500); assert.equal(JSON.stringify(res.body).includes('secret'), false);
});
