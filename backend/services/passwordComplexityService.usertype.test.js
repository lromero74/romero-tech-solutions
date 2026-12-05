// validatePassword must apply the policy of the account type being validated.
// pg Pool.query is stubbed (no database is contacted).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const requested = [];
const POLICIES = {
  client: {
    id: 1, min_length: 6, max_length: 128, require_uppercase: false, require_lowercase: true,
    require_numbers: true, require_special_characters: false, special_character_set: '!@#',
    prevent_common_passwords: true, prevent_user_info_in_password: true,
  },
  employee: {
    id: 2, min_length: 8, max_length: 128, require_uppercase: true, require_lowercase: true,
    require_numbers: true, require_special_characters: true, special_character_set: '!@#',
    prevent_common_passwords: true, prevent_user_info_in_password: true,
  },
};

mock.method(pg.Pool.prototype, 'query', async function (sql, params) {
  if (/FROM password_complexity_requirements/.test(String(sql))) {
    requested.push(params[0]);
    return { rows: [POLICIES[params[0]]] };
  }
  return { rows: [], rowCount: 0 };
});

const { passwordComplexityService } = await import('./passwordComplexityService.js');
const { validatePasswordComplexity } = await import('../utils/passwordUtils.js');

test('client policy: abcdef12 is valid for userType client', async () => {
  const r = await passwordComplexityService.validatePassword('abcdef12', { userType: 'client' });
  assert.equal(r.isValid, true, JSON.stringify(r.feedback));
  assert.equal(requested.at(-1), 'client');
});

test('employee policy: abcdef12 is invalid for userType employee', async () => {
  const r = await passwordComplexityService.validatePassword('abcdef12', { userType: 'employee' });
  assert.equal(r.isValid, false);
});

test('default (no userType) stays the employee policy', async () => {
  const r = await passwordComplexityService.validatePassword('abcdef12', {});
  assert.equal(r.isValid, false);
  assert.equal(requested.at(-1), 'employee');
});

test('unknown userType falls back to employee policy', async () => {
  await passwordComplexityService.validatePassword('abcdef12', { userType: "x'; DROP TABLE users;--" });
  assert.equal(requested.at(-1), 'employee');
});

test('validatePasswordComplexity forwards userType', async () => {
  const r = await validatePasswordComplexity('abcdef12', { userType: 'client' });
  assert.equal(r.isValid, true);
});

test('client policy still rejects personal info', async () => {
  const r = await validatePasswordComplexity('louis1234', { userType: 'client', firstName: 'Louis' });
  assert.equal(r.isValid, false);
});
