// P0 — Working-status route must be gated (no self-bypass).
//
// PUT /employees/:employeeId/working-status auto-flips employment_status_id
// (suspended/active). It must carry requirePermission('modify.employees.enable')
// — a plain gate, NOT requirePermissionOrSelf: employment status must never be
// self-flipped (leave/availability is HR-controlled).
//
// TDD RED note: FAILS pre-fix — the route has no permission middleware.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, 'employees.js'), 'utf8');

function workingStatusBlock() {
  const start = SRC.indexOf("router.put('/employees/:employeeId/working-status'");
  assert.ok(start >= 0, "router.put('/employees/:employeeId/working-status', ...) must exist");
  // Handler runs to end of file (export default router follows).
  const end = SRC.indexOf('export default router', start);
  assert.ok(end > start, 'export default router marker must follow the PUT block');
  return SRC.slice(start, end);
}

test("PUT /employees/:employeeId/working-status gated by requirePermission('modify.employees.enable')", () => {
  const block = workingStatusBlock();
  assert.match(
    block,
    /requirePermission\(\s*['"]modify\.employees\.enable['"]/,
    "working-status route must carry requirePermission('modify.employees.enable')"
  );
});

test('working-status route has NO self-bypass (never self-flippable)', () => {
  const block = workingStatusBlock();
  assert.doesNotMatch(
    block,
    /requirePermissionOrSelf/,
    'working-status route must not use requirePermissionOrSelf'
  );
});
