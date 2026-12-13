/**
 * Service restart (docs/PRPs/service-recovery.md, slice A): validation, request and the
 * per-device switch. The server sends only a service name; the agent restarts it only if the
 * name is in its own monitored list and never builds a shell string.
 */
import { v4 as uuidv4 } from 'uuid';
import { query } from '../config/database.js';
import { permissionService } from '../services/permissionService.js';
import { append as appendAudit } from '../services/actionAuditService.js';

export const SERVICE_RESTART_COMMAND = 'restart_service';
export const SERVICE_RESTART_PERMISSION = 'execute.service_restart.enable';
export const SERVICE_AUTO_RESTART_PERMISSION = 'modify.service_auto_restart.enable';

const MAX_NAME = 128;
// Letters, digits and @ . _ : - ; single spaces allowed in the middle only; no leading '-'.
const NAME_RE = /^[A-Za-z0-9@._:](?:[A-Za-z0-9@._: -]*[A-Za-z0-9@._:-])?$/;

const refuse = (status, code, message) => ({ status, body: { success: false, code, message } });

/** True only for exactly { service: <safe name> }. */
export function isValidRestartParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return false;
  const keys = Object.keys(params);
  if (keys.length !== 1 || keys[0] !== 'service') return false;
  const s = params.service;
  if (typeof s !== 'string' || s.length === 0 || s.length > MAX_NAME) return false;
  return NAME_RE.test(s) && !/ {2,}/.test(s);
}

/** Staff-only payload field; clients never see the switch. */
export function withServiceRestart(row, isEmployee = true) {
  const { service_restart_enabled, auto_restart_enabled, auto_restart_enabled_by, ...rest } = row || {};
  return isEmployee
    ? { ...rest, serviceRestartEnabled: service_restart_enabled === true, serviceAutoRestartEnabled: auto_restart_enabled === true }
    : rest;
}

/**
 * The one authoritative INSERT of a restart_service command (manual and automatic paths).
 * The partial unique index allows one open restart per device + service, so a duplicate
 * inserts nothing. Returns true when the row was inserted, false when one is already open.
 * The command_params are rebuilt here as exactly { service }.
 */
export async function insertRestartCommand({ commandId, deviceId, service, requestedBy, run = query }) {
  const inserted = await run(
    `INSERT INTO agent_commands (
       id, agent_device_id, command_type, command_params,
       requested_by, approval_required, approved_by, status
     ) VALUES ($1, $2, $3, $4, $5, false, $5, 'pending')
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [commandId, deviceId, SERVICE_RESTART_COMMAND, JSON.stringify({ service }), requestedBy]
  );
  return inserted.rows.length > 0;
}

/** Queue a restart. The caller has already established that the user is an employee. */
export async function requestServiceRestart({ deviceId, params, employeeId }) {
  if (!isValidRestartParams(params)) {
    return refuse(400, 'INVALID_COMMAND_PARAMS', 'command_params must be exactly { service: string } with a plain service name');
  }
  if (!(await permissionService.checkPermission(employeeId, SERVICE_RESTART_PERMISSION))) {
    return refuse(403, 'PERMISSION_DENIED', 'Permission denied');
  }
  const { rows } = await query(
    'SELECT service_restart_enabled FROM agent_devices WHERE id = $1 AND soft_delete = false',
    [deviceId]
  );
  if (!rows[0]) return refuse(404, 'AGENT_NOT_FOUND', 'Agent not found or access denied');
  if (rows[0].service_restart_enabled !== true) {
    return refuse(409, 'SERVICE_RESTART_DISABLED', 'Service restart is not enabled for this device.');
  }

  const commandId = uuidv4();
  const rebuilt = { service: params.service };
  // Audit first: a restart must never exist without its record.
  await appendAudit({
    actionType: 'service_restart.request',
    actorEmployeeId: employeeId,
    agentDeviceId: deviceId,
    payload: { command_id: commandId, service: rebuilt.service },
  });

  const inserted = await insertRestartCommand({ commandId, deviceId, service: rebuilt.service, requestedBy: employeeId });
  if (!inserted) {
    return refuse(409, 'BUSY', 'A restart of this service is already waiting or running on this device.');
  }
  return { status: 200, body: { success: true, message: 'Command created', data: { command_id: commandId, status: 'pending' } } };
}

/** Switch the per-device ability on or off; audited with before/after. */
export async function setServiceRestartEnabled({ deviceId, enabled, employeeId, sourceIp, userAgent }) {
  if (typeof enabled !== 'boolean') {
    return refuse(400, 'INVALID_BODY', 'enabled must be a boolean');
  }
  const found = await query(
    'SELECT business_id, device_name, service_restart_enabled, auto_restart_enabled FROM agent_devices WHERE id = $1 AND soft_delete = false',
    [deviceId]
  );
  const prev = found.rows[0];
  if (!prev) return refuse(404, 'AGENT_NOT_FOUND', 'Agent not found');
  // Turning the manual switch off also turns automatic restart off, in the same statement.
  await query(
    `UPDATE agent_devices SET service_restart_enabled = $2,
            auto_restart_enabled = (auto_restart_enabled AND $2),
            auto_restart_enabled_by = CASE WHEN $2 THEN auto_restart_enabled_by ELSE NULL END,
            updated_at = NOW() WHERE id = $1`,
    [deviceId, enabled]
  );
  if (!enabled && prev.auto_restart_enabled === true) {
    await appendAudit({
      actionType: 'device.service_auto_restart.modify',
      actorEmployeeId: employeeId,
      actorBusinessId: prev.business_id,
      agentDeviceId: deviceId,
      payload: { device_name: prev.device_name, before: true, after: false, reason: 'service restart switched off' },
      sourceIp,
      userAgent,
    });
  }
  await appendAudit({
    actionType: 'device.service_restart.modify',
    actorEmployeeId: employeeId,
    actorBusinessId: prev.business_id,
    agentDeviceId: deviceId,
    payload: { device_name: prev.device_name, before: prev.service_restart_enabled === true, after: enabled },
    sourceIp,
    userAgent,
  });
  return { status: 200, body: { success: true, data: { serviceRestartEnabled: enabled } } };
}

/** Switch automatic restart on or off; needs the manual switch on first. Audited before/after. */
export async function setServiceAutoRestartEnabled({ deviceId, enabled, employeeId, sourceIp, userAgent }) {
  if (typeof enabled !== 'boolean') {
    return refuse(400, 'INVALID_BODY', 'enabled must be a boolean');
  }
  const found = await query(
    'SELECT business_id, device_name, service_restart_enabled, auto_restart_enabled FROM agent_devices WHERE id = $1 AND soft_delete = false',
    [deviceId]
  );
  const prev = found.rows[0];
  if (!prev) return refuse(404, 'AGENT_NOT_FOUND', 'Agent not found');
  if (enabled && prev.service_restart_enabled !== true) {
    return refuse(409, 'SERVICE_RESTART_DISABLED', 'Turn on service restart for this device before enabling automatic restart.');
  }
  // The enabling employee is the authorizing actor of every automatic command.
  await query(
    `UPDATE agent_devices SET auto_restart_enabled = $2,
            auto_restart_enabled_by = CASE WHEN $2 THEN $3::uuid ELSE NULL END,
            updated_at = NOW() WHERE id = $1`,
    [deviceId, enabled, employeeId]
  );
  await appendAudit({
    actionType: 'device.service_auto_restart.modify',
    actorEmployeeId: employeeId,
    actorBusinessId: prev.business_id,
    agentDeviceId: deviceId,
    payload: { device_name: prev.device_name, before: prev.auto_restart_enabled === true, after: enabled },
    sourceIp,
    userAgent,
  });
  return { status: 200, body: { success: true, data: { serviceAutoRestartEnabled: enabled } } };
}
