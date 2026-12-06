import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAuthLimiterOptions } from './security.js';

test('authLimiter production: max 20, only failed attempts count', () => {
  const o = buildAuthLimiterOptions(false);
  assert.equal(o.max, 20);
  assert.equal(o.skipSuccessfulRequests, true);
  assert.equal(o.windowMs, 15 * 60 * 1000);
  assert.equal(o.message.code, 'AUTH_RATE_LIMIT_EXCEEDED');
});

test('authLimiter development keeps its lenient max and skips successes', () => {
  const o = buildAuthLimiterOptions(true);
  assert.equal(o.max, 500);
  assert.equal(o.skipSuccessfulRequests, true);
});
