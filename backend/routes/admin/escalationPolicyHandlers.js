import { normalizeEscalationSteps, validateEscalationSteps } from '../../services/escalationSteps.js';

// Handlers for /api/admin/alerts/escalation-policies (mounted from alerts.js; RBAC is applied there).
// Dependencies are injected (`query`) so validation is testable without a database.

const SEVERITY_RE = /^[a-z_]{1,20}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** API shape: UI-facing `trigger_severity` mirrors the severity_levels column; steps are normalised. */
export const presentPolicy = (row) => ({
  ...row,
  trigger_severity: Array.isArray(row.severity_levels) ? row.severity_levels : [],
  escalation_steps: normalizeEscalationSteps(row.escalation_steps),
});

/**
 * Validate the writable fields of a create/update body.
 * Returns { errors, fields } where fields is { column: value } (only columns that were supplied/derived).
 * `roleRows` = [{id, name}] from the roles table (steps may only reference these names).
 */
export function validatePolicyBody(body, roleRows, { creating }) {
  const errors = [];
  const fields = {};
  if (!isPlainObject(body)) return { errors: ['body must be an object'], fields };
  const has = (k) => body[k] !== undefined;

  if (creating || has('policy_name')) {
    const n = body.policy_name;
    if (typeof n !== 'string' || !n.trim() || n.trim().length > 100) errors.push('policy_name must be a non-empty string up to 100 characters');
    else fields.policy_name = n.trim();
  }
  if (has('description')) {
    if (body.description !== null && (typeof body.description !== 'string' || body.description.length > 2000)) errors.push('description must be a string up to 2000 characters');
    else fields.description = body.description;
  }
  if (creating || has('trigger_after_minutes')) {
    const m = body.trigger_after_minutes;
    if (!Number.isInteger(m) || m < 1 || m > 10080) errors.push('trigger_after_minutes must be an integer between 1 and 10080');
    else fields.trigger_after_minutes = m;
  }
  const sev = has('trigger_severity') ? body.trigger_severity : body.severity_levels;
  if (creating || sev !== undefined) {
    if (!Array.isArray(sev) || sev.length === 0 || sev.length > 10 || sev.some(x => typeof x !== 'string' || !SEVERITY_RE.test(x))) {
      errors.push('trigger_severity must be a non-empty array of severity names');
    } else fields.severity_levels = [...new Set(sev)];
  }
  if (has('enabled')) {
    if (typeof body.enabled !== 'boolean') errors.push('enabled must be a boolean');
    else fields.enabled = body.enabled;
  }

  // Legacy columns (kept writable; steps, when given, override the derived ones below).
  for (const k of ['use_email', 'use_sms', 'use_phone_call']) {
    if (has(k)) { if (typeof body[k] !== 'boolean') errors.push(`${k} must be a boolean`); else fields[k] = body[k]; }
  }
  if (has('max_escalations')) {
    if (!Number.isInteger(body.max_escalations) || body.max_escalations < 1 || body.max_escalations > 10) errors.push('max_escalations must be an integer between 1 and 10');
    else fields.max_escalations = body.max_escalations;
  }
  if (has('escalation_interval_minutes')) {
    if (!Number.isInteger(body.escalation_interval_minutes) || body.escalation_interval_minutes < 1 || body.escalation_interval_minutes > 10080) errors.push('escalation_interval_minutes must be an integer between 1 and 10080');
    else fields.escalation_interval_minutes = body.escalation_interval_minutes;
  }
  for (const k of ['escalate_to_role_ids', 'escalate_to_employee_ids']) {
    if (has(k)) {
      if (!Array.isArray(body[k]) || body[k].length > 50 || body[k].some(x => typeof x !== 'string' || !UUID_RE.test(x))) errors.push(`${k} must be an array of UUIDs`);
      else fields[k] = body[k];
    }
  }

  if (has('escalation_steps')) {
    const v = validateEscalationSteps(body.escalation_steps, roleRows.map(r => r.name));
    if (!v.ok) errors.push(...v.errors);
    else {
      const idByName = new Map(roleRows.map(r => [r.name, r.id]));
      const roleNames = [...new Set(v.steps.flatMap(s => s.escalate_to_roles))];
      fields.escalation_steps = JSON.stringify(v.steps);
      // Keep the legacy columns coherent with the steps (escalate_to_role_ids is NOT NULL).
      fields.escalate_to_role_ids = roleNames.map(n => idByName.get(n));
      fields.use_email = v.steps.some(s => s.notify_email);
      fields.use_sms = v.steps.some(s => s.notify_sms);
      fields.max_escalations = v.steps.length;
      if (v.steps.length > 1) fields.escalation_interval_minutes = Math.max(1, v.steps[1].wait_minutes);
    }
  } else if (creating) {
    errors.push('escalation_steps is required');
  }
  return { errors, fields };
}

const COLUMN_TYPES = { escalation_steps: '::jsonb' };

export const buildEscalationPolicyHandlers = (deps) => {
  const { query } = deps;
  const fail = (res, status, message, extra = {}) => res.status(status).json({ success: false, message, ...extra });
  const loadRoles = async () => (await query('SELECT id, name FROM roles WHERE is_active = true')).rows;
  const wrap = (label, fn) => async (req, res) => {
    try { return await fn(req, res); } catch (error) {
      if (error && error.code === '23505') return fail(res, 409, 'A policy with that name already exists');
      console.error(`Error ${label} escalation policy:`, error.message);
      return fail(res, 500, `Failed to ${label} escalation policy`);
    }
  };

  return {
    list: wrap('fetching', async (req, res) => {
      const result = await query('SELECT * FROM alert_escalation_policies ORDER BY created_at DESC');
      return res.json({ success: true, data: result.rows.map(presentPolicy), count: result.rows.length });
    }),

    create: wrap('creating', async (req, res) => {
      const { errors, fields } = validatePolicyBody(req.body, await loadRoles(), { creating: true });
      if (errors.length) return fail(res, 400, 'Invalid escalation policy', { errors });
      const cols = ['description', 'trigger_after_minutes', 'severity_levels', 'policy_name', 'escalation_steps',
        'escalate_to_role_ids', 'escalate_to_employee_ids', 'use_email', 'use_sms', 'use_phone_call', 'max_escalations', 'escalation_interval_minutes', 'enabled']
        .filter(c => fields[c] !== undefined);
      const values = cols.map(c => fields[c]);
      cols.push('created_by'); values.push(req.user?.id ?? null);
      const sql = `INSERT INTO alert_escalation_policies (${cols.join(', ')})
        VALUES (${cols.map((c, i) => `$${i + 1}${COLUMN_TYPES[c] || ''}`).join(', ')}) RETURNING *`;
      const result = await query(sql, values);
      return res.status(201).json({ success: true, message: 'Escalation policy created successfully', data: presentPolicy(result.rows[0]) });
    }),

    update: wrap('updating', async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) return fail(res, 400, 'Invalid policy id');
      const { errors, fields } = validatePolicyBody(req.body, await loadRoles(), { creating: false });
      if (errors.length) return fail(res, 400, 'Invalid escalation policy', { errors });
      const cols = Object.keys(fields); // keys are produced by validatePolicyBody (fixed column names), never user input
      if (cols.length === 0) return fail(res, 400, 'No valid fields to update');
      const sets = cols.map((c, i) => `${c} = $${i + 1}${COLUMN_TYPES[c] || ''}`);
      const sql = `UPDATE alert_escalation_policies SET ${sets.join(', ')}, updated_at = NOW()
        WHERE id = $${cols.length + 1} RETURNING *`;
      const result = await query(sql, [...cols.map(c => fields[c]), id]);
      if (result.rows.length === 0) return fail(res, 404, 'Escalation policy not found');
      return res.json({ success: true, message: 'Escalation policy updated successfully', data: presentPolicy(result.rows[0]) });
    }),
  };
};
