import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackRateLimitMiddleware, trackSuspiciousInputMiddleware } from './securityMonitoring.js';
import { secureErrorHandler } from './productionHardening.js';

const TOKEN = 'Zq3_pay-LINK-secret-token-0123456789abcdefg'; // 43 chars
const logDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'logs', 'security');
const fakeReq = (p, extra = {}) => ({ path: p, method: 'GET', ip: '9.9.9.9', query: {}, body: {}, get: () => 'ua', ...extra });

function captureConsole() {
  const lines = []; const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  return { lines, restore: () => Object.assign(console, orig) };
}

test('a 429 on a pay path never logs the raw token (console + security log file)', async () => {
  assert.equal(TOKEN.length, 43);
  const cap = captureConsole();
  try {
    const res = { status() { return this; } };
    trackRateLimitMiddleware(fakeReq(`/api/public/pay/${TOKEN}/checkout`, { method: 'POST' }), res, () => {});
    res.status(429);
  } finally { cap.restore(); }
  await new Promise(r => setTimeout(r, 200));
  assert.ok(cap.lines.some(l => l.includes('RATE_LIMIT_EXCEEDED') && l.includes('/api/public/pay/[redacted]/checkout')));
  assert.ok(!cap.lines.join('\n').includes(TOKEN));
  const file = path.join(logDir, `security-${new Date().toISOString().split('T')[0]}.log`);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN), 'security log file must not contain the token');
});

test('suspicious-input event on a pay path redacts the endpoint', async () => {
  const cap = captureConsole();
  try { trackSuspiciousInputMiddleware(fakeReq(`/api/public/pay/${TOKEN}`, { query: { q: '<script>x</script>' } }), {}, () => {}); }
  finally { cap.restore(); }
  assert.ok(cap.lines.some(l => l.includes('SUSPICIOUS_INPUT')));
  assert.ok(!cap.lines.join('\n').includes(TOKEN));
});

test('global error handler never logs the raw token path', () => {
  const cap = captureConsole();
  const res = { status() { return this; }, json() { return this; } };
  try { secureErrorHandler(new Error('boom'), fakeReq(`/api/public/pay/${TOKEN}`), res, () => {}); }
  finally { cap.restore(); }
  assert.ok(!cap.lines.join('\n').includes(TOKEN));
});
