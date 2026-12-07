import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyCertIgnores, reevaluateDeviceCertResult, loadIgnoreKeys } from './certIgnoreService.js';
import { certIgnoreKey } from '../utils/certExpiryEvaluation.js';

const NOW = new Date('2026-12-06T00:00:00Z');
const apple = { subject: 'CN=WWDR,O=Apple Inc.', issuer: 'CN=Apple Root CA,O=Apple Inc.', source: 'System.keychain', serial_number: 'a1', not_after: '2023-02-07T00:00:00Z' };
const other = { subject: 'CN=mine', issuer: 'CN=X', source: '/etc/x.pem', serial_number: 'b2', not_after: '2023-02-07T00:00:00Z' };

test('upload recompute: all-ignored device stores info/passed, keeps reported_severity + ignored_certs + certs', () => {
  const r = applyCertIgnores({ total: 1, certs: [apple] }, 'critical', new Set(), NOW);
  assert.equal(r.severity, 'info'); assert.equal(r.passed, true);
  assert.equal(r.payload.reported_severity, 'critical');
  assert.equal(r.payload.certs.length, 1); assert.equal(r.payload.total, 1);
  assert.equal(r.payload.ignored_certs[0].ignored_reason, 'builtin_apple_system');
  assert.deepEqual(r.effectivePayload.certs, []);
});
test('upload recompute: non-ignored expired cert stays critical and reaches the alert payload', () => {
  const r = applyCertIgnores({ certs: [apple, other] }, 'critical', new Set(), NOW);
  assert.equal(r.severity, 'critical'); assert.equal(r.passed, false);
  assert.deepEqual(r.effectivePayload.certs, [other]);
});
test('loadIgnoreKeys builds keys', async () => {
  const keys = await loadIgnoreKeys(async () => ({ rows: [{ serial_number: 'b2', subject: 'CN=mine' }] }), 'agent');
  assert.equal(keys.has(certIgnoreKey('b2', 'CN=mine')), true);
});
test('reevaluate: updates result and resolves only open alerts of ignored certs (resolved_at only)', async () => {
  const calls = [];
  const q = async (text, params) => {
    calls.push({ text, params });
    if (text.includes('FROM agent_check_results')) return { rows: [{ severity: 'critical', payload: { certs: [other], reported_severity: 'critical' } }] };
    if (text.includes('FROM agent_cert_ignores')) return { rows: [{ serial_number: 'b2', subject: 'CN=mine' }] };
    if (text.includes('FROM alert_history')) return { rows: [
      { id: 1, check_type: 'certificate_expiry:expired:b2@2023-02-07T00:00:00Z' },
      { id: 2, check_type: 'certificate_expiry:expired:zz@2023-02-07T00:00:00Z' }] };
    return { rows: [] };
  };
  const r = await reevaluateDeviceCertResult(q, 'agent', NOW);
  assert.equal(r.severity, 'info'); assert.equal(r.resolved, 1);
  const upd = calls.find(c => c.text.startsWith('UPDATE alert_history'));
  assert.deepEqual(upd.params, [[1]]); assert.equal(upd.text.includes('resolved_by'), false);
  const res = calls.find(c => c.text.startsWith('UPDATE agent_check_results'));
  assert.equal(res.params[1], 'info'); assert.equal(res.params[2], true);
});
test('reevaluate: plain certificate_expiry alerts resolved only when severity becomes info', async () => {
  const mkQ = (certs, calls) => async (text, params) => {
    calls.push({ text, params });
    if (text.includes('FROM agent_check_results')) return { rows: [{ severity: 'critical', payload: { certs } }] };
    if (text.includes('FROM agent_cert_ignores')) return { rows: [{ serial_number: 'b2', subject: 'CN=mine' }] };
    if (text.includes('FROM alert_history')) return { rows: [] };
    if (text.startsWith('UPDATE alert_history')) return { rows: [{ id: 368384 }] };
    return { rows: [] };
  };
  const plainSql = (c) => c.text.startsWith('UPDATE alert_history') && c.text.includes("= 'certificate_expiry'");
  let calls = [];
  let r = await reevaluateDeviceCertResult(mkQ([other], calls), 'agent', NOW);
  const u = calls.find(plainSql);
  assert.ok(u); assert.deepEqual(u.params, ['agent']); assert.equal(u.text.includes('resolved_by'), false);
  assert.equal(r.resolved, 1);
  calls = [];
  const live = { ...other, serial_number: 'zz', subject: 'CN=live' };
  r = await reevaluateDeviceCertResult(mkQ([other, live], calls), 'agent', NOW);
  assert.equal(r.severity, 'critical'); assert.equal(calls.some(plainSql), false);
});
test('reevaluate: no stored result is a no-op', async () => {
  assert.deepEqual(await reevaluateDeviceCertResult(async () => ({ rows: [] }), 'a'), { updated: false, severity: null, resolved: 0 });
});
test('monitoring.js upload wires recompute for certificate_expiry only, with fallback', () => {
  const src = readFileSync(new URL('../routes/agents/monitoring.js', import.meta.url), 'utf8');
  assert.match(src, /if \(check_type === 'certificate_expiry'\) \{\s*try \{[\s\S]*loadIgnoreKeys[\s\S]*applyCertIgnores[\s\S]*\} catch/);
  assert.match(src, /payload: alertPayload/);
  assert.match(src, /JSON\.stringify\(storedPayload\)/);
});
