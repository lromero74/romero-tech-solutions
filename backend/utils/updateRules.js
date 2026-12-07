/**
 * Per-device package update rules (single authoritative implementation).
 *
 * Admins can block specific package managers for updates on a device (e.g. a
 * host that must be updated through its own maintenance procedure). Enforced
 * server-side by assertUpdateAllowed() wherever an update_packages agent
 * command is created. Input is untrusted: strict allow-list for managers,
 * plain-text-only hint.
 */
import { query } from '../config/database.js';

// Mirrors the managers the RTS monitoring agent supports
// (rts-monitoring-agent/internal/updatepkgs/validate.go). Keep in sync.
export const ALLOWED_UPDATE_MANAGERS = Object.freeze([
  'apt', 'dnf', 'pacman', 'zypper', 'brew', 'pip', 'npm',
  'cargo', 'gem', 'flatpak', 'snap', 'winget', 'choco', 'winupdate'
]);

export const MAX_BLOCKED_MANAGERS = 20;
export const MAX_HINT_LENGTH = 200;
export const UPDATE_MANAGER_BLOCKED = 'UPDATE_MANAGER_BLOCKED';
const DEFAULT_HINT = "Use this host's own maintenance procedure.";

export class UpdateRuleError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UpdateRuleError';
  }
}

/** Validate + dedupe. Throws UpdateRuleError on anything not an allowed manager name. */
export function sanitizeBlockedManagers(arr) {
  if (!Array.isArray(arr)) throw new UpdateRuleError('blocked_update_managers must be an array');
  if (arr.length > MAX_BLOCKED_MANAGERS) {
    throw new UpdateRuleError(`blocked_update_managers may contain at most ${MAX_BLOCKED_MANAGERS} entries`);
  }
  const out = [];
  for (const m of arr) {
    if (typeof m !== 'string' || !ALLOWED_UPDATE_MANAGERS.includes(m)) {
      throw new UpdateRuleError('blocked_update_managers contains an unsupported package manager');
    }
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

/** Plain text: strip control chars/newlines, trim, cap length. Empty -> null. */
export function sanitizeHint(str) {
  if (str === null || str === undefined) return null;
  if (typeof str !== 'string') throw new UpdateRuleError('update_block_hint must be a string');
  // eslint-disable-next-line no-control-regex
  const cleaned = str.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_HINT_LENGTH).trim();
  return cleaned === '' ? null : cleaned;
}

/** Pure decision: { allowed } or { allowed:false, message }. */
export function evaluateUpdateRule(rule, manager) {
  const blocked = Array.isArray(rule?.blocked_update_managers) ? rule.blocked_update_managers : [];
  const m = typeof manager === 'string' ? manager.trim().toLowerCase() : '';
  if (!m || !blocked.includes(m)) return { allowed: true };
  const hint = typeof rule.update_block_hint === 'string' && rule.update_block_hint.trim()
    ? rule.update_block_hint.trim() : DEFAULT_HINT;
  return {
    allowed: false,
    code: UPDATE_MANAGER_BLOCKED,
    message: `Updates through '${m}' are blocked on this device by an admin rule. ${hint}`
  };
}

/** Reads the device row and evaluates the rule. */
export async function assertUpdateAllowed(deviceId, manager) {
  const { rows } = await query(
    'SELECT blocked_update_managers, update_block_hint FROM agent_devices WHERE id = $1',
    [deviceId]
  );
  return evaluateUpdateRule(rows[0], manager);
}

/** Response body for a refused user-initiated request (HTTP 409). */
export function blockedResponseBody(decision) {
  return { success: false, code: UPDATE_MANAGER_BLOCKED, message: decision.message };
}

/**
 * Staff-only payload fields. Replaces the raw columns with camelCase for
 * employees and strips them entirely for clients.
 */
export function withUpdateRules(row, isEmployee = true) {
  const { blocked_update_managers, update_block_hint, containers_detected, ...rest } = row || {};
  if (!isEmployee) return rest;
  return {
    ...rest,
    blockedUpdateManagers: Array.isArray(blocked_update_managers) ? blocked_update_managers : [],
    updateBlockHint: update_block_hint ?? null,
    containersDetected: containers_detected ?? null
  };
}
