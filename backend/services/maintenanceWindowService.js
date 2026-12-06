/**
 * Maintenance windows: planned periods during which NEW alerts for a device
 * (or every device of a business) are recorded but not notified/escalated.
 * All functions take an injected `queryFn(text, params)`. Pure SQL helpers.
 */

export const MAX_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
export const REASON_MIN = 3;
export const REASON_MAX = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);

/**
 * Active window covering the agent at `at`, or null. Start inclusive, end exclusive,
 * cancelled windows ignored. Device windows match the device; business windows
 * (agent_device_id NULL) match that business; business_id NULL (staff) matches all.
 */
export async function findActiveWindow(queryFn, agentId, businessId, at = new Date()) {
  const { rows } = await queryFn(
    `SELECT id, business_id, agent_device_id, starts_at, ends_at, reason
       FROM maintenance_windows
      WHERE cancelled_at IS NULL
        AND starts_at <= $3 AND ends_at > $3
        AND (agent_device_id = $1
             OR (agent_device_id IS NULL AND (business_id IS NULL OR business_id = $2)))
      ORDER BY ends_at DESC
      LIMIT 1`,
    [agentId, businessId || null, at]
  );
  return rows[0] || null;
}

export async function isInMaintenance(queryFn, agentId, businessId, at = new Date()) {
  return (await findActiveWindow(queryFn, agentId, businessId, at)) !== null;
}

/**
 * Called right after an alert_history row is inserted. If a window covers the agent,
 * flags the row suppressed and returns true (caller must then NOT route it).
 * Fails open (returns false) on error so a bug here never silences real alerts.
 */
export async function markAlertIfSuppressed(queryFn, alertId, agentId, at = new Date()) {
  try {
    const { rows } = await queryFn('SELECT business_id FROM agent_devices WHERE id = $1', [agentId]);
    const win = await findActiveWindow(queryFn, agentId, rows[0]?.business_id ?? null, at);
    if (!win) return false;
    await queryFn(
      `UPDATE alert_history SET suppressed_by_maintenance = true, maintenance_window_id = $2 WHERE id = $1`,
      [alertId, win.id]
    );
    return true;
  } catch (err) {
    console.error('🚨 MAINTENANCE CHECK FAILED - failing open, alert will be routed:', err);
    return false;
  }
}

/** Validate create input. Returns { ok, value } or { ok:false, errors[] }. Pure. */
export function validateWindowInput(body, now = new Date()) {
  const errors = [];
  const b = body && typeof body === 'object' ? body : {};
  if (!isUuid(b.agent_device_id)) errors.push('agent_device_id must be a valid id');
  const s = typeof b.starts_at === 'string' ? Date.parse(b.starts_at) : NaN;
  const e = typeof b.ends_at === 'string' ? Date.parse(b.ends_at) : NaN;
  if (Number.isNaN(s)) errors.push('starts_at must be an ISO date');
  if (Number.isNaN(e)) errors.push('ends_at must be an ISO date');
  if (!Number.isNaN(s) && !Number.isNaN(e)) {
    if (e <= s) errors.push('ends_at must be after starts_at');
    else if (e - s > MAX_DURATION_MS) errors.push('window may not exceed 7 days');
    if (e <= now.getTime()) errors.push('ends_at must be in the future');
  }
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    errors.push(`reason must be ${REASON_MIN}-${REASON_MAX} characters`);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { agent_device_id: b.agent_device_id, starts_at: new Date(s).toISOString(), ends_at: new Date(e).toISOString(), reason } };
}

/** Create a device-level window. business_id is taken from the device (never from input). */
export async function createWindow(queryFn, { agent_device_id, starts_at, ends_at, reason }, createdBy) {
  const dev = await queryFn('SELECT business_id FROM agent_devices WHERE id = $1', [agent_device_id]);
  if (dev.rows.length === 0) return { ok: false, reason: 'device_not_found' };
  const { rows } = await queryFn(
    `INSERT INTO maintenance_windows (business_id, agent_device_id, starts_at, ends_at, reason, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [dev.rows[0].business_id, agent_device_id, starts_at, ends_at, reason, createdBy || null]
  );
  return { ok: true, window: rows[0] };
}

/** Windows for a device that are active or upcoming (not cancelled, not ended). */
export async function listWindowsForDevice(queryFn, agentDeviceId, now = new Date()) {
  const { rows } = await queryFn(
    `SELECT id, business_id, agent_device_id, starts_at, ends_at, reason, created_by, created_at
       FROM maintenance_windows
      WHERE agent_device_id = $1 AND cancelled_at IS NULL AND ends_at > $2
      ORDER BY starts_at ASC`,
    [agentDeviceId, now]
  );
  return rows;
}

export async function cancelWindow(queryFn, id, now = new Date()) {
  const { rows } = await queryFn(
    `UPDATE maintenance_windows SET cancelled_at = $2 WHERE id = $1 AND cancelled_at IS NULL RETURNING id`,
    [id, now]
  );
  return rows.length > 0;
}
