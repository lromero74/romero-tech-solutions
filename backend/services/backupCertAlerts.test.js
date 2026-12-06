import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateBackupMetric, certBand, evaluateCertPayload,
  processBackupMetric, processCertificatePayload,
  CERT_MAX_ALERTS_PER_REPORT,
} from './backupCertAlerts.js';

const NOW = new Date('2026-12-06T00:00:00Z');
const inDays = d => new Date(NOW.getTime() + d * 86400000).toISOString();

test('backup: healthy/zero issues -> no alert', () => {
  assert.equal(evaluateBackupMetric({ backups_with_issues: 0 }), null);
  assert.equal(evaluateBackupMetric({}), null);
  assert.equal(evaluateBackupMetric(null), null);
});
test('backup: issues -> warning naming the metric and failing backups', () => {
  const a = evaluateBackupMetric({ backups_with_issues: 1, backups_detected: 2,
    backup_data: [{ name: 'Veeam', error_message: 'job failed' }, { name: 'TM', status: 'idle' }] });
  assert.equal(a.severity, 'warning');
  assert.equal(a.label, 'Backup issues detected');
  assert.match(a.description, /Veeam/);
  assert.doesNotMatch(a.description, /TM/);
});
test('certBand thresholds', () => {
  assert.equal(certBand(31), null);
  assert.deepEqual(certBand(30), { band: '30d', severity: 'warning' });
  assert.deepEqual(certBand(15), { band: '30d', severity: 'warning' });
  assert.deepEqual(certBand(14), { band: '14d', severity: 'warning' });
  assert.deepEqual(certBand(8), { band: '14d', severity: 'warning' });
  assert.deepEqual(certBand(7), { band: '7d', severity: 'critical' });
  assert.deepEqual(certBand(1), { band: '7d', severity: 'critical' });
  assert.deepEqual(certBand(0), { band: 'expired', severity: 'critical' });
  assert.deepEqual(certBand(-30), { band: 'expired', severity: 'critical' });
  assert.equal(certBand(-31), null); // stale trust-store root
  assert.equal(certBand(NaN), null);
});
test('evaluateCertPayload: tightest band per cert, unique ids, skips far/stale/bad', () => {
  const certs = [
    { subject: 'a', serial_number: '1', not_after: inDays(20) },
    { subject: 'b', serial_number: '2', not_after: inDays(5) },
    { subject: 'c', serial_number: '3', not_after: inDays(90) },
    { subject: 'd', serial_number: '4', not_after: inDays(-400) },
    { subject: 'e', serial_number: '5', not_after: 'garbage' },
    { subject: 'f', serial_number: '6', not_after: inDays(-2) },
  ];
  const r = evaluateCertPayload({ certs }, NOW);
  assert.equal(r.length, 3);
  assert.equal(r[0].payload.subject, 'f');
  assert.equal(r[0].severity, 'critical');
  assert.match(r[0].check_type, /^certificate_expiry:expired:6@/);
  assert.match(r[1].check_type, /^certificate_expiry:7d:2@/);
  assert.match(r[2].check_type, /^certificate_expiry:30d:1@/);
  assert.equal(r[2].severity, 'warning');
});
test('evaluateCertPayload: caps alerts per report and tolerates missing certs', () => {
  const certs = Array.from({ length: 30 }, (_, i) => ({ subject: `s${i}`, serial_number: `${i}`, not_after: inDays(3) }));
  assert.equal(evaluateCertPayload({ certs }, NOW).length, CERT_MAX_ALERTS_PER_REPORT);
  assert.deepEqual(evaluateCertPayload({}, NOW), []);
  assert.deepEqual(evaluateCertPayload(null, NOW), []);
});

function makeDeps(existing = []) {
  const fired = [];
  return {
    fired,
    query: async (sql, params) => {
      const ct = params[1];
      return { rows: existing.includes(ct) || fired.some(f => f.check_type === ct) ? [{ id: 1 }] : [] };
    },
    fire: async i => { fired.push(i); return { fired: true, alertHistoryId: fired.length }; },
  };
}

test('cert dedupe: same band not repeated on later reports; new band fires', async () => {
  const deps = makeDeps();
  const cert = { subject: 'x', serial_number: '9', not_after: inDays(20) };
  const base = { agent_device_id: 'ag', business_id: 'b', device_name: 'd', now: NOW };
  assert.equal((await processCertificatePayload({ ...base, payload: { certs: [cert] } }, deps)).length, 1);
  assert.equal((await processCertificatePayload({ ...base, payload: { certs: [cert] } }, deps)).length, 0);
  // same cert, 11 days later (still same not_after) crosses into the 7d band... simulate with later now
  const later = new Date(NOW.getTime() + 15 * 86400000); // 5 days left
  assert.equal((await processCertificatePayload({ ...base, now: later, payload: { certs: [cert] } }, deps)).length, 1);
  assert.equal(deps.fired.length, 2);
  assert.equal(deps.fired[1].severity, 'critical');
});
test('backup dedupe: open alert suppresses; none raised -> fires once', async () => {
  const deps = makeDeps();
  const m = { backups_with_issues: 1 };
  const a = { agent_device_id: 'ag', business_id: 'b', device_name: 'd', metric: m };
  assert.equal((await processBackupMetric(a, deps)).length, 1);
  assert.equal((await processBackupMetric(a, deps)).length, 0);
  assert.equal((await processBackupMetric({ ...a, metric: { backups_with_issues: 0 } }, makeDeps())).length, 0);
});

import { isSystemTrustSource } from './backupCertAlerts.js';
test('system CA trust bundles are ignored, user/leaf certs still alert', () => {
  for (const src of ['/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/certs/ca-certificates.crt', '/etc/ssl/cert.pem', '/Library/Keychains/System.keychain']) {
    assert.equal(isSystemTrustSource(src), true, src);
  }
  for (const src of ['/etc/nginx/ssl/site.pem', '/Users/x/Library/Keychains/login.keychain-db', 'LocalMachine\\My', undefined, null]) {
    assert.equal(isSystemTrustSource(src), false, String(src));
  }
  const certs = [
    { subject: 'Entrust root', serial_number: '1', not_after: inDays(-2), source: '/etc/pki/tls/certs/ca-bundle.crt' },
    { subject: 'my leaf', serial_number: '2', not_after: inDays(-2), source: '/etc/nginx/ssl/site.pem' },
  ];
  const r = evaluateCertPayload({ certs }, NOW);
  assert.equal(r.length, 1);
  assert.equal(r[0].payload.subject, 'my leaf');
});
