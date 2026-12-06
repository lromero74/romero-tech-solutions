// Source-lint for migration 102 (cannot be run against a real DB here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SQL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations', '102_escalation_steps.sql'), 'utf8');

test('migration 102: idempotent column, array check, set-based backfill that only fills empty steps', () => {
  assert.match(SQL, /ADD COLUMN IF NOT EXISTS escalation_steps JSONB NOT NULL DEFAULT '\[\]'::jsonb/);
  assert.match(SQL, /jsonb_typeof\(escalation_steps\) = 'array'/);
  assert.match(SQL, /UPDATE alert_escalation_policies p[\s\S]*generate_series\(1, LEAST\(GREATEST\(COALESCE\(p2\.max_escalations, 1\), 1\), 10\)\)/);
  assert.equal((SQL.match(/escalation_steps = '\[\]'::jsonb/g) || []).length, 2); // inner filter + outer re-check
  assert.doesNotMatch(SQL, /\bLOOP\b|\bFOR\b\s+\w+\s+IN\b/i); // set-based, no PL/pgSQL loops
  assert.match(SQL, /FROM roles r\s+WHERE r\.id = ANY\(p2\.escalate_to_role_ids\)/);
  for (const k of ["'order'", "'wait_minutes'", "'escalate_to_roles'", "'notify_email'", "'notify_sms'", "'notify_websocket'"]) assert.ok(SQL.includes(k), k);
});

test('migration 102: master switch seeded OFF, never overwritten, rollback documented', () => {
  assert.match(SQL, /'alert_escalation',\s*'\{"enabled": false\}'::jsonb/);
  assert.match(SQL, /ON CONFLICT \(setting_key\) DO NOTHING/);
  assert.doesNotMatch(SQL, /"enabled": true/);
  assert.match(SQL, /ROLLBACK:[\s\S]*DROP COLUMN IF EXISTS escalation_steps/);
  assert.match(SQL, /^BEGIN;$[\s\S]*^COMMIT;$/m);
});
