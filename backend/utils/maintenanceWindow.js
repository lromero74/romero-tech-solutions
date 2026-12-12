/**
 * Host maintenance window: constants and pure rules (no database).
 *
 * The server never sends a command line: a run carries only { dry_run }. Everything else is
 * declared by the host owner in the agent's local configuration.
 */
import { sanitizeBool } from './rdpReady.js';

export const MAINTENANCE_COMMAND = 'run_maintenance_window';
export const MAINTENANCE_PERMISSION = 'execute.maintenance_window.enable';
/** Approving any other command type that waits for approval needs this. */
export const COMMAND_PERMISSION = 'send.agent_commands.enable';

export const APPROVAL_EXPIRY_HOURS = 24;
/** An approved run the host never picked up must not fire later at a time nobody chose. */
export const PICKUP_EXPIRY_MINUTES = 30;
/** The agent caps a host's timeout at 480 minutes; then the same 30 minutes of grace. */
export const RESULT_EXPIRY_MINUTES = 480 + 30;

/** True only for exactly { dry_run: <boolean> }. */
export function isValidRunParams(params) {
  return !!params && typeof params === 'object' && !Array.isArray(params)
    && Object.keys(params).length === 1 && typeof params.dry_run === 'boolean';
}

/** Heartbeat facts from the (untrusted) agent payload; anything not a boolean is ignored. */
export function sanitizeMaintenanceFacts(body) {
  return {
    available: sanitizeBool(body?.maintenance_window_available),
    dryRun: sanitizeBool(body?.maintenance_window_dry_run),
    requiresApproval: sanitizeBool(body?.maintenance_window_requires_approval),
  };
}

/**
 * Staff-only payload fields. Replaces the raw columns with camelCase for employees and strips
 * them entirely for clients.
 */
export function withMaintenanceWindow(row, isEmployee = true, eligibleApprovers = null) {
  const {
    maintenance_window_available,
    maintenance_window_dry_run,
    maintenance_window_requires_approval,
    ...rest
  } = row || {};
  if (!isEmployee) return rest;
  return {
    ...rest,
    maintenanceWindowAvailable: maintenance_window_available ?? null,
    maintenanceWindowDryRun: maintenance_window_dry_run ?? null,
    maintenanceWindowRequiresApproval: maintenance_window_requires_approval ?? null,
    maintenanceWindowEligibleApprovers:
      maintenance_window_requires_approval === true ? eligibleApprovers : null,
  };
}

/** Clients never see maintenance runs (nor their output). */
export function hideFromClients(commands) {
  return commands.filter((c) => c.command_type !== MAINTENANCE_COMMAND);
}
