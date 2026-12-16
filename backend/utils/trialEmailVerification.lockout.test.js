// Trial verification codes: CSPRNG generation + per-email attempt lockout.
// Pass-2 sweep, Medium: Math.random() codes with unlimited guesses fall to
// enumeration (10^6 space, shared IP limiter only).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import pg from 'pg';

const future = new Date(Date.now() + 15 * 60 * 1000).toISOString();

function stubPool(rows) {
  const calls = [];
  mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
    calls.push({ sql: String(sql), params });
    if (/^\s*SELECT/i.test(sql)) return { rows, rowCount: rows.length };
    return { rows: [], rowCount: 0 };
  });
  return calls;
}

test('generator emits 6-digit numeric codes from a CSPRNG', async () => {
  const src = fs.readFileSync(new URL('./trialEmailVerificationUtils.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Math\.random\s*\(/, 'must not call Math.random for codes');
  const { generateTrialVerificationCode } = await import('./trialEmailVerificationUtils.js');
  for (let i = 0; i < 50; i++) {
    assert.match(generateTrialVerificationCode(), /^\d{6}$/);
  }
});

test('locked-out email is rejected without checking the code', async () => {
  const calls = stubPool([{
    verification_code: '123456', expires_at: future, used: false,
    failed_attempts: 10, trial_data: {},
  }]);
  try {
    const { validateTrialEmailVerificationCode } = await import('./trialEmailVerificationUtils.js');
    const result = await validateTrialEmailVerificationCode('a@b.c', '123456');
    assert.equal(result.valid, false);
    assert.match(result.message || '', /too many|locked|new code/i);
    assert.ok(!calls.some((c) => /SET used = TRUE/i.test(c.sql)), 'must not mark used');
  } finally {
    mock.reset();
  }
});

test('a mismatch log contains no codes', async () => {
  const logged = [];
  const logSpy = mock.method(console, 'log', (...args) => { logged.push(args.join(' ')); });
  const calls = stubPool([{
    verification_code: '123456', expires_at: future, used: false,
    failed_attempts: 3, trial_data: {},
  }]);
  try {
    const { validateTrialEmailVerificationCode } = await import('./trialEmailVerificationUtils.js');
    await validateTrialEmailVerificationCode('a@b.c', '000000');
    const out = logged.join('\n');
    assert.doesNotMatch(out, /123456/, 'stored code leaked to logs');
    assert.doesNotMatch(out, /000000/, 'provided code leaked to logs');
  } finally {
    logSpy.mock.restore();
    mock.reset();
  }
});

test('a mismatch increments the per-email attempt counter', async () => {
  const calls = stubPool([{
    verification_code: '123456', expires_at: future, used: false,
    failed_attempts: 3, trial_data: {},
  }]);
  try {
    const { validateTrialEmailVerificationCode } = await import('./trialEmailVerificationUtils.js');
    const result = await validateTrialEmailVerificationCode('a@b.c', '000000');
    assert.equal(result.valid, false);
    assert.ok(calls.some((c) => /failed_attempts/i.test(c.sql)), 'must persist the attempt');
    // The increment must hit only the row just evaluated (latest for the
    // email), never every row that address ever had.
    assert.ok(
      calls.some((c) => /failed_attempts/i.test(c.sql) && /LIMIT 1/i.test(c.sql)),
      'attempt UPDATE must be scoped to a single row'
    );
  } finally {
    mock.reset();
  }
});
