/**
 * Patch-scan honesty: resolve which patch columns to store for one metrics
 * payload. A missing scan must never read as "clean" on the dashboard.
 *
 * - patch_scan_ok === true: the payload reflects a completed scan
 *   (including a genuinely empty one) — store it as-is.
 * - patch_scan_ok === false: the scan failed or never ran, so the
 *   payload's patch fields are unknown — carry the last-known values
 *   forward from the previous row (or explicit unknowns when there is no
 *   history). The scan timestamp stays at the original scan so the
 *   dashboard can show the data's age.
 * - flag absent (older agents): legacy zero-fill behavior, unchanged.
 */

const PATCH_COLUMNS = `
  patches_available, security_patches_available, patches_require_reboot,
  os_patches_data, distro_upgrade, clt_update_available, patch_scan_at
`;

// Carried last-knowns older than this escalate to explicit unknowns
// (zeros + flag + no timestamp): a month-old scan is not context,
// it is archaeology.
const MAX_CARRY_MS = 7 * 24 * 3600 * 1000;

const asJson = (v) => {
  if (v === null || v === undefined) return null;
  return typeof v === 'string' ? v : JSON.stringify(v);
};

const legacyColumns = (metric) => ({
  patches_available: metric.patches_available || 0,
  security_patches_available: metric.security_patches_available || 0,
  patches_require_reboot: metric.patches_require_reboot || false,
  os_patches_data: metric.os_patches_data ? JSON.stringify(metric.os_patches_data) : null,
  distro_upgrade: metric.distro_upgrade ? JSON.stringify(metric.distro_upgrade) : null,
  clt_update_available: metric.clt_update_available || false,
});

export async function resolvePatchScanColumns(metric, agentDeviceId, queryFn) {
  const m = metric || {};

  if (m.patch_scan_ok === true) {
    return {
      ...legacyColumns(m),
      patch_scan_ok: true,
      patch_scan_at: m.patch_scan_at || new Date().toISOString(),
    };
  }

  if (m.patch_scan_ok === false) {
    const prev = await queryFn(
      `SELECT ${PATCH_COLUMNS} FROM agent_metrics
       WHERE agent_device_id = $1 ORDER BY collected_at DESC LIMIT 1`,
      [agentDeviceId]
    );
    const row = prev?.rows?.[0];
    // No history, or a last-known scan older than the carry window:
    // show unknown-without-numbers rather than ancient numbers.
    const scanAt = row?.patch_scan_at ? new Date(row.patch_scan_at) : null;
    const stale = !scanAt || Number.isNaN(scanAt.getTime()) ? false
      : Date.now() - scanAt.getTime() > MAX_CARRY_MS;
    if (!row || stale) {
      return {
        patches_available: 0,
        security_patches_available: 0,
        patches_require_reboot: false,
        os_patches_data: null,
        distro_upgrade: null,
        clt_update_available: false,
        patch_scan_ok: false,
        patch_scan_at: null,
      };
    }
    return {
      patches_available: row.patches_available ?? 0,
      security_patches_available: row.security_patches_available ?? 0,
      patches_require_reboot: row.patches_require_reboot ?? false,
      os_patches_data: asJson(row.os_patches_data),
      distro_upgrade: asJson(row.distro_upgrade),
      clt_update_available: row.clt_update_available ?? false,
      patch_scan_ok: false,
      patch_scan_at: row.patch_scan_at,
    };
  }

  return { ...legacyColumns(m), patch_scan_ok: null, patch_scan_at: null };
}
