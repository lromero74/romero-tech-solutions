/**
 * Alert incidents (internal-only tracked work for serious monitoring alerts).
 * NOT service_requests: see the header of migrations/096_alert_incidents.sql for why.
 * Every function takes an injected `queryFn(text, params)`. Hooks (maybeOpenIncidentForAlert,
 * noteAlertResolved) never throw into the alert path.
 */

export const SETTING_KEY = 'alert_ticket_automation';
export const SEVERITY_RANK = Object.freeze({ info: 0, low: 1, warning: 2, medium: 3, high: 4, critical: 5 });
export const MIN_SEVERITIES = ['critical', 'high', 'medium', 'warning', 'low'];
export const DISABLED_SETTINGS = Object.freeze({ enabled: false, minSeverity: 'critical', dedupeHours: 24 });
export const NOTE_MAX = 2000;
export const STATUSES = ['open', 'acknowledged', 'resolved'];
export const PAGE_SIZE_MAX = 100;
const SETTING_KEYS = ['enabled', 'minSeverity', 'dedupeHours'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isIntInRange = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const parseJson = (raw) => {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return null; }
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** severity >= minSeverity (unknown severities never qualify). */
export function meetsSeverity(severity, minSeverity) {
  const a = SEVERITY_RANK[severity];
  const b = SEVERITY_RANK[minSeverity];
  return a !== undefined && b !== undefined && a >= b;
}

/** Stable grouping key for an alert row: health checks by check_type, metric alerts by metric+type. */
export function alertCategory(alert) {
  if (alert.alert_type === 'health_check') {
    const ind = parseJson(alert.indicators_triggered);
    const ct = isPlainObject(ind) && typeof ind.check_type === 'string' ? ind.check_type : 'unknown';
    return `health_check:${ct}`.slice(0, 120);
  }
  return `${alert.metric_type || 'unknown'}:${alert.alert_type || 'unknown'}`.slice(0, 120);
}

// ---------------------------------------------------------------------------
// Settings (same shape as referralService settings)
// ---------------------------------------------------------------------------

export function validateSettingsInput(input) {
  if (!isPlainObject(input)) return { ok: false, errors: ['value must be an object'] };
  const errors = [];
  for (const k of Object.keys(input)) if (!SETTING_KEYS.includes(k)) errors.push(`unexpected key: ${k}`);
  for (const k of SETTING_KEYS) if (!(k in input)) errors.push(`missing key: ${k}`);
  if ('enabled' in input && typeof input.enabled !== 'boolean') errors.push('enabled must be a boolean');
  if ('minSeverity' in input && !MIN_SEVERITIES.includes(input.minSeverity)) {
    errors.push(`minSeverity must be one of ${MIN_SEVERITIES.join(', ')}`);
  }
  if ('dedupeHours' in input && !isIntInRange(input.dedupeHours, 1, 720)) errors.push('dedupeHours must be an integer 1..720');
  if (errors.length) return { ok: false, errors };
  return { ok: true, settings: Object.fromEntries(SETTING_KEYS.map((k) => [k, input[k]])) };
}

/** Missing or invalid stored setting => disabled defaults (fail closed). */
export async function getSettings(queryFn) {
  const res = await queryFn('SELECT setting_value FROM system_settings WHERE setting_key = $1', [SETTING_KEY]);
  if (!res.rows || res.rows.length === 0) return { ...DISABLED_SETTINGS };
  const v = validateSettingsInput(parseJson(res.rows[0].setting_value));
  return v.ok ? v.settings : { ...DISABLED_SETTINGS };
}

export async function saveSettings(queryFn, input) {
  const v = validateSettingsInput(input);
  if (!v.ok) return v;
  const res = await queryFn(
    `INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
     VALUES ($1, $2::jsonb, 'alerts', 'Alert incident automation settings.')
     ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
     RETURNING setting_value`,
    [SETTING_KEY, JSON.stringify(v.settings)]
  );
  return { ok: true, value: res.rows[0]?.setting_value ?? v.settings };
}

// ---------------------------------------------------------------------------
// Automation hooks
// ---------------------------------------------------------------------------

const addSystemNote = (queryFn, incidentId, note) => queryFn(
  `INSERT INTO alert_incident_notes (incident_id, author_employee_id, is_system, note)
   VALUES ($1, NULL, true, $2)`,
  [incidentId, String(note).slice(0, NOTE_MAX)]
);

/**
 * Open (or join) an incident for a freshly created alert. Returns
 * { action: 'skipped'|'opened'|'joined', reason?, incidentId? } and NEVER throws.
 * Call only AFTER the maintenance-suppression check; suppressed rows are skipped again here
 * as defence in depth.
 */
export async function maybeOpenIncidentForAlert(queryFn, alertId, deps = {}) {
  try {
    if (!Number.isInteger(alertId)) return { action: 'skipped', reason: 'invalid_alert_id' };
    const settings = await (deps.getSettings || getSettings)(queryFn);
    if (!settings.enabled) return { action: 'skipped', reason: 'disabled' };

    // Device business comes from agent_devices (never from the alert payload).
    const { rows } = await queryFn(
      `SELECT ah.id, ah.agent_id, ah.metric_type, ah.alert_type, ah.severity, ah.alert_title,
              ah.indicators_triggered, ah.suppressed_by_maintenance, ah.resolved_at,
              ad.business_id
         FROM alert_history ah
         LEFT JOIN agent_devices ad ON ad.id = ah.agent_id
        WHERE ah.id = $1`,
      [alertId]
    );
    const alert = rows[0];
    if (!alert) return { action: 'skipped', reason: 'alert_not_found' };
    if (alert.suppressed_by_maintenance) return { action: 'skipped', reason: 'suppressed_by_maintenance' };
    if (!alert.agent_id || !alert.business_id) return { action: 'skipped', reason: 'no_device_or_business' };
    if (!meetsSeverity(alert.severity, settings.minSeverity)) return { action: 'skipped', reason: 'below_severity' };

    const category = alertCategory(alert);
    const existing = await queryFn(
      `SELECT id FROM alert_incidents
        WHERE agent_device_id = $1 AND business_id = $2 AND category = $3
          AND status <> 'resolved'
          AND opened_at >= now() - ($4 || ' hours')::interval
        ORDER BY opened_at DESC LIMIT 1`,
      [alert.agent_id, alert.business_id, category, String(settings.dedupeHours)]
    );

    if (existing.rows.length > 0) {
      const incidentId = existing.rows[0].id;
      const link = await queryFn(
        `INSERT INTO alert_incident_alerts (alert_id, incident_id) VALUES ($1, $2)
         ON CONFLICT (alert_id) DO NOTHING RETURNING id`,
        [alertId, incidentId]
      );
      if (link.rows.length === 0) return { action: 'skipped', reason: 'already_linked', incidentId };
      await queryFn(
        `UPDATE alert_incidents
            SET alert_count = alert_count + 1, last_alert_id = $2, updated_at = now()
          WHERE id = $1`,
        [incidentId, alertId]
      );
      return { action: 'joined', incidentId };
    }

    const created = await queryFn(
      `INSERT INTO alert_incidents
         (agent_device_id, business_id, category, severity, title, first_alert_id, last_alert_id)
       VALUES ($1, $2, $3, $4, $5, $6, $6)
       RETURNING id`,
      [alert.agent_id, alert.business_id, category, alert.severity, String(alert.alert_title || category).slice(0, 255), alertId]
    );
    const incidentId = created.rows[0].id;
    const link = await queryFn(
      `INSERT INTO alert_incident_alerts (alert_id, incident_id) VALUES ($1, $2)
       ON CONFLICT (alert_id) DO NOTHING RETURNING id`,
      [alertId, incidentId]
    );
    if (link.rows.length === 0) {
      // Lost a race: the alert is already linked elsewhere. Remove the empty incident.
      await queryFn('DELETE FROM alert_incidents WHERE id = $1', [incidentId]);
      return { action: 'skipped', reason: 'already_linked' };
    }
    await addSystemNote(queryFn, incidentId, `Opened automatically from alert #${alertId} (${alert.severity}).`);
    return { action: 'opened', incidentId };
  } catch (err) {
    console.error('[alertIncidentService] maybeOpenIncidentForAlert failed (alert path unaffected):', err.message);
    return { action: 'skipped', reason: 'error' };
  }
}

/** Fire-and-forget wrapper used at the choke points. Always returns synchronously. */
export function fireIncidentForAlert(queryFn, alertId) {
  Promise.resolve()
    .then(() => maybeOpenIncidentForAlert(queryFn, alertId))
    .catch((err) => console.error('[alertIncidentService] hook failed:', err?.message));
}

/** Alert resolved: add a system note to its incident. Does NOT resolve the incident. Never throws. */
export async function noteAlertResolved(queryFn, alertId) {
  try {
    if (!Number.isInteger(alertId) && !/^\d+$/.test(String(alertId))) return { noted: false };
    const { rows } = await queryFn(
      'SELECT incident_id FROM alert_incident_alerts WHERE alert_id = $1',
      [Number(alertId)]
    );
    if (rows.length === 0) return { noted: false };
    await addSystemNote(queryFn, rows[0].incident_id, `Underlying alert #${Number(alertId)} was resolved.`);
    return { noted: true, incidentId: rows[0].incident_id };
  } catch (err) {
    console.error('[alertIncidentService] noteAlertResolved failed (alert path unaffected):', err.message);
    return { noted: false };
  }
}

export function fireAlertResolved(queryFn, alertId) {
  Promise.resolve()
    .then(() => noteAlertResolved(queryFn, alertId))
    .catch((err) => console.error('[alertIncidentService] resolve hook failed:', err?.message));
}

// ---------------------------------------------------------------------------
// Staff operations
// ---------------------------------------------------------------------------

export function validateNote(note) {
  const t = typeof note === 'string' ? note.trim() : '';
  if (t.length < 1 || t.length > NOTE_MAX) return { ok: false, errors: [`note must be 1-${NOTE_MAX} characters`] };
  return { ok: true, note: t };
}

export function parseListFilters(q = {}) {
  const errors = [];
  const out = { status: null, businessId: null, page: 1, pageSize: 25 };
  if (q.status !== undefined && q.status !== '') {
    if (!STATUSES.includes(q.status)) errors.push(`status must be one of ${STATUSES.join(', ')}`); else out.status = q.status;
  }
  if (q.business_id !== undefined && q.business_id !== '') {
    if (!isUuid(q.business_id)) errors.push('business_id must be a valid id'); else out.businessId = q.business_id;
  }
  if (q.page !== undefined) {
    const p = Number(q.page);
    if (!Number.isInteger(p) || p < 1 || p > 100000) errors.push('page must be a positive integer'); else out.page = p;
  }
  if (q.pageSize !== undefined) {
    const s = Number(q.pageSize);
    if (!Number.isInteger(s) || s < 1 || s > PAGE_SIZE_MAX) errors.push(`pageSize must be 1..${PAGE_SIZE_MAX}`); else out.pageSize = s;
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

export async function listIncidents(queryFn, { status, businessId, page, pageSize }) {
  const where = [];
  const params = [];
  if (status) { params.push(status); where.push(`i.status = $${params.length}`); }
  if (businessId) { params.push(businessId); where.push(`i.business_id = $${params.length}`); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await queryFn(`SELECT COUNT(*)::int AS n FROM alert_incidents i ${clause}`, params);
  const lim = [...params, pageSize, (page - 1) * pageSize];
  const { rows } = await queryFn(
    `SELECT i.id, i.agent_device_id, i.business_id, i.category, i.severity, i.title, i.status,
            i.assigned_employee_id, i.alert_count, i.opened_at, i.acknowledged_at, i.resolved_at,
            i.updated_at, ad.device_name, b.business_name,
            e.first_name AS assignee_first_name, e.last_name AS assignee_last_name
       FROM alert_incidents i
       LEFT JOIN agent_devices ad ON ad.id = i.agent_device_id
       LEFT JOIN businesses b ON b.id = i.business_id
       LEFT JOIN employees e ON e.id = i.assigned_employee_id
       ${clause}
      ORDER BY CASE i.status WHEN 'resolved' THEN 1 ELSE 0 END, i.opened_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    lim
  );
  return { incidents: rows, total: total.rows[0]?.n ?? 0, page, pageSize };
}

export async function getIncident(queryFn, id) {
  const inc = await queryFn(
    `SELECT i.*, ad.device_name, b.business_name,
            e.first_name AS assignee_first_name, e.last_name AS assignee_last_name
       FROM alert_incidents i
       LEFT JOIN agent_devices ad ON ad.id = i.agent_device_id
       LEFT JOIN businesses b ON b.id = i.business_id
       LEFT JOIN employees e ON e.id = i.assigned_employee_id
      WHERE i.id = $1`,
    [id]
  );
  if (inc.rows.length === 0) return null;
  const alerts = await queryFn(
    `SELECT ah.id, ah.alert_title, ah.severity, ah.triggered_at, ah.resolved_at
       FROM alert_incident_alerts l JOIN alert_history ah ON ah.id = l.alert_id
      WHERE l.incident_id = $1 ORDER BY ah.triggered_at DESC LIMIT 200`,
    [id]
  );
  const notes = await queryFn(
    `SELECT n.id, n.note, n.is_system, n.created_at, n.author_employee_id,
            e.first_name AS author_first_name, e.last_name AS author_last_name
       FROM alert_incident_notes n LEFT JOIN employees e ON e.id = n.author_employee_id
      WHERE n.incident_id = $1 ORDER BY n.created_at ASC LIMIT 500`,
    [id]
  );
  return { incident: inc.rows[0], alerts: alerts.rows, notes: notes.rows };
}

/** open -> acknowledged. Returns false when the incident is missing or not open. */
export async function acknowledgeIncident(queryFn, id, employeeId) {
  const { rows } = await queryFn(
    `UPDATE alert_incidents
        SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = $2, updated_at = now()
      WHERE id = $1 AND status = 'open' RETURNING id`,
    [id, employeeId]
  );
  if (rows.length === 0) return false;
  await queryFn(
    `INSERT INTO alert_incident_notes (incident_id, author_employee_id, is_system, note)
     VALUES ($1, $2, true, 'Acknowledged.')`, [id, employeeId]);
  return true;
}

/** open|acknowledged -> resolved (manual only; never done automatically). */
export async function resolveIncident(queryFn, id, employeeId, note = null) {
  const { rows } = await queryFn(
    `UPDATE alert_incidents
        SET status = 'resolved', resolved_at = now(), resolved_by = $2, updated_at = now()
      WHERE id = $1 AND status <> 'resolved' RETURNING id`,
    [id, employeeId]
  );
  if (rows.length === 0) return false;
  await queryFn(
    `INSERT INTO alert_incident_notes (incident_id, author_employee_id, is_system, note)
     VALUES ($1, $2, true, $3)`, [id, employeeId, note ? `Resolved: ${note}` : 'Resolved.']);
  return true;
}

/** Assignee must be a real employee (null unassigns). Returns {ok}|{ok:false,reason}. */
export async function assignIncident(queryFn, id, assigneeId, actorId) {
  if (assigneeId !== null) {
    const emp = await queryFn('SELECT id FROM employees WHERE id = $1', [assigneeId]);
    if (emp.rows.length === 0) return { ok: false, reason: 'assignee_not_found' };
  }
  const { rows } = await queryFn(
    `UPDATE alert_incidents SET assigned_employee_id = $2, updated_at = now()
      WHERE id = $1 AND status <> 'resolved' RETURNING id`,
    [id, assigneeId]
  );
  if (rows.length === 0) return { ok: false, reason: 'not_found_or_resolved' };
  await queryFn(
    `INSERT INTO alert_incident_notes (incident_id, author_employee_id, is_system, note)
     VALUES ($1, $2, true, $3)`, [id, actorId, assigneeId ? 'Assigned.' : 'Unassigned.']);
  return { ok: true };
}

export async function addNote(queryFn, id, employeeId, rawNote) {
  const v = validateNote(rawNote);
  if (!v.ok) return { ok: false, reason: 'invalid_note', errors: v.errors };
  const exists = await queryFn('SELECT id FROM alert_incidents WHERE id = $1', [id]);
  if (exists.rows.length === 0) return { ok: false, reason: 'not_found' };
  const { rows } = await queryFn(
    `INSERT INTO alert_incident_notes (incident_id, author_employee_id, is_system, note)
     VALUES ($1, $2, false, $3) RETURNING id, note, created_at`, [id, employeeId, v.note]);
  return { ok: true, note: rows[0] };
}
