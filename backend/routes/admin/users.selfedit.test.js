// T1 — Self-edit privilege strip for PUT /admin/users/:id (spec §1.3, §8).
//
// TDD RED notes (recorded 2026-12-04, before fix):
// - (a) guard test PASSES pre-fix (gate already exists — proves non-masking: the
//   file can see the route block).
// - (b) strip tests FAIL pre-fix: `isSelfAction` appears nowhere in users.js and
//   no privileged-key strip exists.
// - (c) non-self tests assert the strip is CONDITIONAL on a self predicate and
//   that the privileged application code still exists; an unconditional strip
//   (delete-everything) would fail (c).
//
// The self predicate is the REAL permissionService.isSelfAction (same helper the
// requirePermissionOrSelf middleware uses), not a stub.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { permissionService } from '../../services/permissionService.js';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, 'users.js'), 'utf8');

// Slice out the PUT /users/:id handler block for scoped assertions.
function putHandlerBlock() {
  const start = SRC.indexOf("router.put('/users/:id'");
  assert.ok(start >= 0, "router.put('/users/:id', ...) must exist");
  const end = SRC.indexOf("router.delete('/users/:id'", start);
  assert.ok(end > start, 'DELETE /users/:id marker must follow the PUT block');
  return SRC.slice(start, end);
}

// --- Real self predicate (same helper the middleware uses) ---

test('isSelfAction predicate: same id is self, different id is not', () => {
  assert.equal(permissionService.isSelfAction('emp-1', 'emp-1'), true);
  assert.equal(permissionService.isSelfAction('emp-1', 'emp-2'), false);
});

// --- (a) Guard unchanged ---

test("(a) PUT /users/:id still gated by requirePermissionOrSelf('modify.users.enable')", () => {
  const block = putHandlerBlock();
  assert.match(
    block,
    /requirePermissionOrSelf\(\s*['"]modify\.users\.enable['"]/,
    'self-bypass gate must remain on the PUT route'
  );
});

// --- (b) Self strip: FAILS pre-fix ---

const PRIVILEGED_KEYS = [
  'role',
  'roles',
  'isActive',
  'employeeStatus',
  'terminationDate',
  'hireDate',
  'employeeNumber',
  'isOnVacation',
  'isOutSick',
  'isOnOtherLeave',
  'closeActiveSessions',
  'businessId',
  'businessName',
  'department',
  'jobTitle',
];

test('(b) handler detects self-action via permissionService.isSelfAction', () => {
  const block = putHandlerBlock();
  assert.match(
    block,
    /permissionService\.isSelfAction\s*\(\s*req\.session\?\.userId/,
    'handler must call permissionService.isSelfAction(req.session.userId, …)'
  );
});

test('(b) handler strips privileged keys from req.body on self-edit', () => {
  const block = putHandlerBlock();
  // The strip list lives at module scope; the handler must consume it.
  for (const key of PRIVILEGED_KEYS) {
    assert.ok(
      SRC.includes(`'${key}'`) || SRC.includes(`"${key}"`),
      `strip list must name privileged key '${key}'`
    );
  }
  assert.match(
    block,
    /SELF_EDIT_STRIP_FIELDS/,
    'PUT handler must iterate the module-scope SELF_EDIT_STRIP_FIELDS list'
  );
  assert.match(
    block,
    /delete\s+req\.body\[/,
    'stripped keys must be deleted from req.body before validation/update'
  );
});

test('(b) self-strip attempts are audit-logged, not silently swallowed', () => {
  const block = putHandlerBlock();
  assert.match(
    block,
    /logPermissionAttempt/,
    'stripped-field attempts must go through the permission-audit path'
  );
  assert.match(block, /console\.warn/, 'stripped-field attempts must console.warn at minimum');
});

// --- (c) Non-self path still applies privileged fields: FAILS on unconditional strip ---

test('(c) strip is conditional on the self predicate (non-self path untouched)', () => {
  const block = putHandlerBlock();
  const selfIdx = block.indexOf('isSelfAction');
  const deleteIdx = block.indexOf('delete req.body[');
  assert.ok(selfIdx >= 0 && deleteIdx >= 0, 'both predicate and strip must exist');
  // The delete must live inside a self-conditional block: find an `if (...self...)`
  // between the predicate call and the delete.
  const between = block.slice(selfIdx, deleteIdx);
  assert.match(
    between,
    /if\s*\([^)]*[Ss]elf[^)]*\)/,
    'strip must be guarded by an if (…self…) conditional, not applied unconditionally'
  );
});

test('(c) privileged application code still present for authorized non-self edits', () => {
  const block = putHandlerBlock();
  assert.match(block, /updateEmployeeRoles\(id,\s*rolesArray\)/, 'role updates must still apply');
  assert.match(block, /is_active\s*=\s*\$/, 'is_active update must still exist');
  assert.match(block, /updateEmployeeStatus\(id,\s*employeeStatus\)/, 'status updates must still apply');
  assert.match(block, /updateEmployeeDepartment\(id,\s*department\)/, 'department updates must still apply');
});
