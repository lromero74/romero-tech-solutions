import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_UPDATE_MANAGERS, sanitizeBlockedManagers, sanitizeHint, evaluateUpdateRule,
  withUpdateRules, UpdateRuleError, UPDATE_MANAGER_BLOCKED
} from './updateRules.js';

test('allowed managers are exactly the agent-supported set', () => {
  assert.deepEqual([...ALLOWED_UPDATE_MANAGERS].sort(), [
    'apt', 'brew', 'cargo', 'choco', 'dnf', 'flatpak', 'gem', 'npm',
    'pacman', 'pip', 'snap', 'winget', 'winupdate', 'zypper'
  ]);
});

test('sanitizeBlockedManagers accepts, dedupes, preserves order', () => {
  assert.deepEqual(sanitizeBlockedManagers(['dnf', 'apt', 'dnf']), ['dnf', 'apt']);
  assert.deepEqual(sanitizeBlockedManagers([]), []);
});

test('sanitizeBlockedManagers rejects hostile / unknown input', () => {
  const bad = [
    ['yum'], ['DNF'], ['dnf '], ["dnf'; DROP TABLE agent_devices;--"], ['dnf,apt'],
    ['{dnf}'], [''], [null], [5], [{ a: 1 }], [['dnf']], ['dnf'.repeat(100)],
    'dnf', null, undefined, { 0: 'dnf' },
    Array.from({ length: 21 }, () => 'dnf')
  ];
  for (const b of bad) assert.throws(() => sanitizeBlockedManagers(b), UpdateRuleError, JSON.stringify(b)?.slice(0, 40));
});

test('sanitizeHint: trim, cap 200, strip control chars and newlines, empty -> null', () => {
  assert.equal(sanitizeHint('  hello  '), 'hello');
  assert.equal(sanitizeHint('a\r\nb\tc\u0000d\u001b[31m'), 'a b c d [31m');
  assert.equal(sanitizeHint('x'.repeat(300)).length, 200);
  assert.equal(sanitizeHint(''), null);
  assert.equal(sanitizeHint('   \n\t '), null);
  assert.equal(sanitizeHint(null), null);
  assert.equal(sanitizeHint(undefined), null);
  assert.equal(sanitizeHint("'; DROP TABLE x;--"), "'; DROP TABLE x;--"); // plain text; parameterised SQL, React-escaped
  assert.throws(() => sanitizeHint(5), UpdateRuleError);
  assert.throws(() => sanitizeHint({ a: 1 }), UpdateRuleError);
});

test('evaluateUpdateRule matrix', () => {
  const rule = { blocked_update_managers: ['dnf'], update_block_hint: 'Run the maintenance job.' };
  assert.deepEqual(evaluateUpdateRule(rule, 'apt'), { allowed: true });
  const d = evaluateUpdateRule(rule, 'dnf');
  assert.equal(d.allowed, false);
  assert.equal(d.code, UPDATE_MANAGER_BLOCKED);
  assert.equal(d.message, "Updates through 'dnf' are blocked on this device by an admin rule. Run the maintenance job.");
  assert.equal(evaluateUpdateRule({ blocked_update_managers: ['dnf'], update_block_hint: null }, 'DNF ').message,
    "Updates through 'dnf' are blocked on this device by an admin rule. Use this host's own maintenance procedure.");
  assert.deepEqual(evaluateUpdateRule({ blocked_update_managers: [] }, 'dnf'), { allowed: true });
  assert.deepEqual(evaluateUpdateRule(undefined, 'dnf'), { allowed: true });
  assert.deepEqual(evaluateUpdateRule(rule, undefined), { allowed: true });
});

test('no RTS-specific script name in helper defaults', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('./updateRules.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /fedora|rts-?box|\.sh\b/i);
});

test('withUpdateRules: employees get camelCase, clients get nothing', () => {
  const row = { id: 1, blocked_update_managers: ['dnf'], update_block_hint: 'h', containers_detected: true };
  assert.deepEqual(withUpdateRules(row, true), { id: 1, blockedUpdateManagers: ['dnf'], updateBlockHint: 'h', containersDetected: true });
  assert.deepEqual(withUpdateRules(row, false), { id: 1 });
  assert.deepEqual(withUpdateRules({ id: 2 }, true),
    { id: 2, blockedUpdateManagers: [], updateBlockHint: null, containersDetected: null });
});
