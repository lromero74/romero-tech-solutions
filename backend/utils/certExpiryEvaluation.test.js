import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCertificateExpiry, certIgnoreKey } from './certExpiryEvaluation.js';

const NOW = new Date('2026-12-06T00:00:00Z');
const apple = {
  subject: 'CN=Apple Worldwide Developer Relations Certification Authority,OU=G3,O=Apple Inc.,C=US',
  issuer: 'CN=Apple Root CA,OU=Apple Certification Authority,O=Apple Inc.,C=US',
  source: 'System.keychain', not_after: '2023-02-07T21:48:47Z', serial_number: 'abc', days_until_expiry: -1000,
};
const live = (over = {}) => ({ subject: 'CN=x', issuer: 'CN=Other CA', source: '/etc/ssl/x.pem', serial_number: '01', not_after: '2026-12-20T00:00:00Z', ...over });

test('real Apple example: expired, Apple issuer, System.keychain => ignored, info', () => {
  const r = evaluateCertificateExpiry([apple], new Set(), NOW);
  assert.equal(r.severity, 'info');
  assert.equal(r.effective.length, 0);
  assert.equal(r.ignored[0].ignored_reason, 'builtin_apple_system');
});
test('non-Apple expired cert is still critical', () => {
  assert.equal(evaluateCertificateExpiry([live({ not_after: '2023-01-01T00:00:00Z' })], new Set(), NOW).severity, 'critical');
});
test('Apple issuer from another source is not ignored', () => {
  assert.equal(evaluateCertificateExpiry([{ ...apple, source: '/Library/x.pem' }], new Set(), NOW).severity, 'critical');
});
test('thresholds: <7 critical, <30 warning, else info', () => {
  assert.equal(evaluateCertificateExpiry([live({ not_after: '2026-12-10T00:00:00Z' })], [], NOW).severity, 'critical');
  assert.equal(evaluateCertificateExpiry([live({ not_after: '2026-12-20T00:00:00Z' })], [], NOW).severity, 'warning');
  assert.equal(evaluateCertificateExpiry([live({ not_after: '2027-06-01T00:00:00Z' })], [], NOW).severity, 'info');
});
test('device ignore list matches serial AND subject; same serial other subject not ignored', () => {
  const c = live({ not_after: '2023-01-01T00:00:00Z' });
  const keys = new Set([certIgnoreKey('01', 'CN=x')]);
  let r = evaluateCertificateExpiry([c], keys, NOW);
  assert.equal(r.severity, 'info'); assert.equal(r.ignored[0].ignored_reason, 'device_list');
  r = evaluateCertificateExpiry([{ ...c, subject: 'CN=other' }], keys, NOW);
  assert.equal(r.severity, 'critical'); assert.equal(r.ignored.length, 0);
});
test('soonest is the earliest effective cert; ignored ones excluded', () => {
  const later = live({ serial_number: '02', not_after: '2027-06-01T00:00:00Z' });
  const r = evaluateCertificateExpiry([apple, later, live()], new Set(), NOW);
  assert.equal(r.soonest.serial_number, '01'); assert.equal(r.severity, 'warning');
});
test('malformed input never throws', () => {
  for (const bad of [null, undefined, 5, 'x', {}, [null, 3, 'a', {}, { not_after: 'nope' }, { issuer: 5, source: 5 }]]) {
    const r = evaluateCertificateExpiry(bad, null, 'garbage');
    assert.ok(['info', 'warning', 'critical'].includes(r.severity));
  }
  assert.equal(evaluateCertificateExpiry([{ days_until_expiry: 3 }], [], NOW).severity, 'critical');
});
