import { test } from 'node:test';
import assert from 'node:assert/strict';

// Pass-2 sweep, Medium: CSRF_SECRET must be required in production so a
// missing var can never silently mint attacker-computable CSRF tokens.
import { validateEnvironmentConfig } from './productionHardening.js';

function withEnv(overrides, fn) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = process.env[key];
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('production without CSRF_SECRET fails validation', () => {
  withEnv({ NODE_ENV: 'production', CSRF_SECRET: undefined }, () => {
    const result = validateEnvironmentConfig();
    assert.ok(
      result.errors.some((e) => e.includes('CSRF_SECRET')),
      `expected a CSRF_SECRET error, got: ${JSON.stringify(result.errors)}`
    );
  });
});

test('production with a sufficiently long CSRF_SECRET raises no CSRF error', () => {
  withEnv({ NODE_ENV: 'production', CSRF_SECRET: 'x'.repeat(64) }, () => {
    const result = validateEnvironmentConfig();
    assert.ok(
      !result.errors.some((e) => e.includes('CSRF_SECRET')),
      `unexpected CSRF_SECRET error: ${JSON.stringify(result.errors)}`
    );
  });
});
