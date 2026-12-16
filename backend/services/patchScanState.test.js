// Patch-scan honesty: a missing scan must never read as "clean".
//
// The agent sends patch_scan_ok=true only when the payload's patch fields
// come from a completed scan (including a genuinely empty one). When the
// flag is explicitly false (cold cache after restart, failing scan), the
// payload's patch fields are unknown — so we carry the last-known values
// forward from the previous row instead of zero-filling. Rows from older
// agents without the flag (NULL) keep the legacy zero-fill behavior.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePatchScanColumns } from './patchScanState.js';

const PREV = {
  patches_available: 3,
  security_patches_available: 1,
  patches_require_reboot: true,
  os_patches_data: [{ name: 'Safari' }],
  distro_upgrade: { CurrentRelease: '26.6.2' },
  clt_update_available: false,
  // Two days ago: safely inside the 7-day carry window, safely in the past.
  patch_scan_at: new Date(Date.now() - 2 * 24 * 3600 * 1000),
};

const stubQuery = (rows) => async () => ({ rows });

test('scan-ok stores the payload values with the scan time', async () => {
  const cols = await resolvePatchScanColumns(
    { patches_available: 3, security_patches_available: 1, patches_require_reboot: true,
      os_patches_data: PREV.os_patches_data, distro_upgrade: PREV.distro_upgrade,
      patch_scan_ok: true, patch_scan_at: '2026-12-15T15:00:00Z' },
    'agent-1', stubQuery([PREV])
  );
  assert.equal(cols.patches_available, 3);
  assert.equal(cols.patches_require_reboot, true);
  assert.equal(cols.patch_scan_ok, true);
  assert.equal(cols.os_patches_data, JSON.stringify(PREV.os_patches_data));
  assert.equal(new Date(cols.patch_scan_at).toISOString(), '2026-12-15T15:00:00.000Z');
});

test('scan-ok with zero patches stores a genuine clean (not unknown)', async () => {
  const cols = await resolvePatchScanColumns(
    { patches_available: 0, patch_scan_ok: true }, 'agent-1', stubQuery([PREV])
  );
  assert.equal(cols.patches_available, 0);
  assert.equal(cols.patch_scan_ok, true);
  assert.equal(cols.os_patches_data, null);
});

test('explicit unknown carries the last-known values forward', async () => {
  const cols = await resolvePatchScanColumns(
    { patch_scan_ok: false }, 'agent-1', stubQuery([PREV])
  );
  assert.equal(cols.patches_available, 3);
  assert.equal(cols.security_patches_available, 1);
  assert.equal(cols.patches_require_reboot, true);
  assert.equal(cols.patch_scan_ok, false);
  assert.equal(cols.os_patches_data, JSON.stringify(PREV.os_patches_data));
  assert.equal(cols.distro_upgrade, JSON.stringify(PREV.distro_upgrade));
  assert.equal(new Date(cols.patch_scan_at).toISOString(), PREV.patch_scan_at.toISOString());
});

test('carried values older than 7 days escalate to explicit unknowns', async () => {
  const cols = await resolvePatchScanColumns(
    { patch_scan_ok: false },
    'agent-1',
    stubQuery([{ ...PREV, patch_scan_at: new Date('2026-12-01T00:00:00Z') }])
  );
  assert.equal(cols.patch_scan_ok, false);
  assert.equal(cols.patches_available, 0);
  assert.equal(cols.os_patches_data, null);
  assert.equal(cols.patch_scan_at, null);
});

test('explicit unknown with no history stores explicit unknowns', async () => {
  const cols = await resolvePatchScanColumns({ patch_scan_ok: false }, 'agent-1', stubQuery([]));
  assert.equal(cols.patches_available, 0);
  assert.equal(cols.patch_scan_ok, false);
  assert.equal(cols.patch_scan_at, null);
});

test('legacy payloads without the flag keep zero-fill behavior', async () => {
  const cols = await resolvePatchScanColumns(
    { patches_available: 5, patches_require_reboot: true }, 'agent-1', stubQuery([PREV])
  );
  assert.equal(cols.patches_available, 5);
  assert.equal(cols.patch_scan_ok, null);
  assert.equal(cols.patch_scan_at, null);
});
