/**
 * Pure helpers for alert escalation steps (no DB, no I/O).
 * alert_escalation_policies.escalation_steps (migration 102) is a JSONB array of
 *   { order, wait_minutes, escalate_to_roles: [role NAMES], notify_email, notify_sms, notify_websocket }
 * which is exactly what alertEscalationService reads (step.order / wait_minutes / escalate_to_roles /
 * notify_*). `normalizeEscalationSteps` is lenient (read side, never throws); `validateEscalationSteps`
 * is strict (write side, whitelists keys, renumbers order 1..n).
 */

export const MAX_ESCALATION_STEPS = 10;
export const MAX_WAIT_MINUTES = 10080; // 7 days
export const CHANNEL_KEYS = Object.freeze(['notify_email', 'notify_sms', 'notify_websocket']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Normalise a policy's escalation steps into a clean array (read side).
 * Accepts an array, a JSON string (jsonb read back as text), or anything else
 * (null/undefined/{}/garbage -> []). Each step must have a finite numeric `order`
 * and a non-empty `escalate_to_roles` array; `wait_minutes` is clamped to
 * 0..MAX_WAIT_MINUTES (default 0); notify_* are strict booleans (absent -> false).
 * Invalid steps are dropped.
 */
export function normalizeEscalationSteps(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const steps = [];
  for (const s of value) {
    if (!isPlainObject(s)) continue;
    const order = Number(s.order);
    const roles = Array.isArray(s.escalate_to_roles)
      ? s.escalate_to_roles.filter(r => typeof r === 'string' && r.length > 0)
      : [];
    if (!Number.isFinite(order) || roles.length === 0) continue;
    const wait = Number(s.wait_minutes);
    steps.push({
      ...s,
      order,
      escalate_to_roles: roles,
      wait_minutes: Number.isFinite(wait) && wait >= 0 ? Math.min(wait, MAX_WAIT_MINUTES) : 0,
      notify_email: s.notify_email === true,
      notify_sms: s.notify_sms === true,
      notify_websocket: s.notify_websocket === true,
    });
  }
  return steps;
}

/**
 * Strictly validate steps from an API body (write side).
 * @param {unknown} input candidate array
 * @param {Iterable<string>} knownRoleNames names that exist in the roles table
 * @returns {{ok:true, steps:object[]}|{ok:false, errors:string[]}}
 *   steps are whitelisted, deduped and renumbered 1..n; step 1 wait_minutes is forced to 0
 *   (the service starts step 1 at policy.trigger_after_minutes and ignores its wait).
 */
export function validateEscalationSteps(input, knownRoleNames) {
  if (!Array.isArray(input)) return { ok: false, errors: ['escalation_steps must be an array'] };
  if (input.length === 0) return { ok: false, errors: ['escalation_steps must contain at least one step'] };
  if (input.length > MAX_ESCALATION_STEPS) {
    return { ok: false, errors: [`escalation_steps may contain at most ${MAX_ESCALATION_STEPS} steps`] };
  }
  const known = new Set(knownRoleNames);
  const errors = [];
  const steps = [];
  let prevOrder = -Infinity;
  input.forEach((s, i) => {
    const label = `step ${i + 1}`;
    if (!isPlainObject(s)) { errors.push(`${label} must be an object`); return; }
    if (!Number.isInteger(s.order) || s.order < 1) errors.push(`${label}: order must be a positive integer`);
    else if (s.order <= prevOrder) errors.push(`${label}: order must be unique and increasing`);
    else prevOrder = s.order;
    if (typeof s.wait_minutes !== 'number' || !Number.isInteger(s.wait_minutes)
      || s.wait_minutes < 0 || s.wait_minutes > MAX_WAIT_MINUTES) {
      errors.push(`${label}: wait_minutes must be an integer between 0 and ${MAX_WAIT_MINUTES}`);
    }
    let roles = [];
    if (!Array.isArray(s.escalate_to_roles) || s.escalate_to_roles.length === 0
      || s.escalate_to_roles.some(r => typeof r !== 'string')) {
      errors.push(`${label}: escalate_to_roles must be a non-empty array of role names`);
    } else {
      roles = [...new Set(s.escalate_to_roles)];
      const unknown = roles.filter(r => !known.has(r));
      if (unknown.length) errors.push(`${label}: unknown role(s): ${unknown.map(r => JSON.stringify(r.slice(0, 50))).join(', ')}`);
    }
    for (const k of CHANNEL_KEYS) {
      if (k in s && typeof s[k] !== 'boolean') errors.push(`${label}: ${k} must be a boolean`);
    }
    if (!CHANNEL_KEYS.some(k => s[k] === true)) errors.push(`${label}: at least one notification channel must be enabled`);
    steps.push({
      order: i + 1,
      wait_minutes: i === 0 ? 0 : s.wait_minutes,
      escalate_to_roles: roles,
      notify_email: s.notify_email === true,
      notify_sms: s.notify_sms === true,
      notify_websocket: s.notify_websocket === true,
    });
  });
  return errors.length ? { ok: false, errors } : { ok: true, steps };
}
