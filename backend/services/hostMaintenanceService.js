/**
 * Host maintenance window: request, second-person approval and expiry of agent_commands rows.
 * Each function returns { status, body } so the route stays a thin adapter.
 */
import { v4 as uuidv4 } from 'uuid';
import { query } from '../config/database.js';
import { permissionService } from './permissionService.js';
import { append as appendAudit } from './actionAuditService.js';
import { sanitizeHint, UpdateRuleError } from '../utils/updateRules.js';
import {
  MAINTENANCE_COMMAND,
  MAINTENANCE_PERMISSION,
  APPROVAL_EXPIRY_HOURS,
  PICKUP_EXPIRY_MINUTES,
  RESULT_EXPIRY_MINUTES,
  isValidRunParams,
  withMaintenanceWindow,
} from '../utils/maintenanceWindow.js';
import { SEND_COMMANDS_PERMISSION } from '../utils/commandPolicy.js';

const refuse = (status, code, message) => ({ status, body: { success: false, code, message } });
const busy = () =>
  refuse(409, 'MAINTENANCE_WINDOW_BUSY', 'A maintenance run is already waiting or running on this device.');
const unavailable = () =>
  refuse(409, 'MAINTENANCE_WINDOW_UNAVAILABLE', 'This device does not report a maintenance window.');

/**
 * Close rows that would otherwise stay open forever. Cheap and idempotent; called whenever a
 * device's commands are read or written. A late agent result still overwrites the row.
 */
export async function expireStaleCommands(deviceId) {
  const closed = [];
  const collect = (res) => { for (const r of res?.rows || []) closed.push(r.id); };
  collect(await query(
    `UPDATE agent_commands
        SET status = 'cancelled', error_message = 'approval expired', completed_at = NOW()
      WHERE agent_device_id = $1 AND status = 'pending'
        AND approval_required IS TRUE AND approved_by IS NULL
        AND created_at < NOW() - make_interval(hours => $2)
      RETURNING id`,
    [deviceId, APPROVAL_EXPIRY_HOURS]
  ));
  collect(await query(
    `UPDATE agent_commands
        SET status = 'cancelled', error_message = 'not picked up by the host in time', completed_at = NOW()
      WHERE agent_device_id = $1 AND command_type = $2 AND status = 'pending'
        AND (approval_required IS NOT TRUE OR approved_by IS NOT NULL)
        AND COALESCE(approved_at, created_at) < NOW() - make_interval(mins => $3)
      RETURNING id`,
    [deviceId, MAINTENANCE_COMMAND, PICKUP_EXPIRY_MINUTES]
  ));
  collect(await query(
    `UPDATE agent_commands
        SET status = 'failed', error_message = 'no result reported', completed_at = NOW()
      WHERE agent_device_id = $1 AND command_type = $2 AND status IN ('delivered', 'executing')
        AND COALESCE(started_at, delivered_at, created_at) < NOW() - make_interval(mins => $3)
      RETURNING id`,
    [deviceId, MAINTENANCE_COMMAND, RESULT_EXPIRY_MINUTES]
  ));
  await notifyCommandsFinished(closed);
}

/**
 * Scheduled-run bookkeeping and failure alerts for commands that just ended. Imported lazily
 * (the scheduled service imports this module) and never allowed to break the caller.
 */
export async function notifyCommandsFinished(commandIds) {
  if (!commandIds || commandIds.length === 0) return;
  try {
    const { onCommandFinished } = await import('./scheduledMaintenanceService.js');
    for (const id of commandIds) await onCommandFinished(id);
  } catch (err) {
    console.error('Maintenance completion hook failed:', err);
  }
}

/** Queue a preview or run. The caller has already established that the user is an employee. */
export async function requestMaintenanceRun({ deviceId, params, employeeId }) {
  if (!isValidRunParams(params)) {
    return refuse(400, 'INVALID_COMMAND_PARAMS', 'command_params must be exactly { dry_run: boolean }');
  }
  if (!(await permissionService.checkPermission(employeeId, MAINTENANCE_PERMISSION))) {
    return refuse(403, 'PERMISSION_DENIED', 'Permission denied');
  }

  const { rows } = await query(
    `SELECT maintenance_window_available, maintenance_window_dry_run, maintenance_window_requires_approval
       FROM agent_devices WHERE id = $1 AND soft_delete = false`,
    [deviceId]
  );
  if (!rows[0]) return refuse(404, 'AGENT_NOT_FOUND', 'Agent not found or access denied');
  if (rows[0].maintenance_window_available !== true) return unavailable();
  if (params.dry_run && rows[0].maintenance_window_dry_run !== true) {
    return refuse(409, 'MAINTENANCE_WINDOW_NO_DRY_RUN', 'This device does not offer a preview.');
  }

  await expireStaleCommands(deviceId);

  const commandId = uuidv4();
  // Decided by the host's own configuration, never by the request body.
  const approvalRequired = rows[0].maintenance_window_requires_approval === true;

  // Audit first: a run must never exist without its record.
  await appendAudit({
    actionType: 'maintenance_window.request',
    actorEmployeeId: employeeId,
    agentDeviceId: deviceId,
    payload: { command_id: commandId, dry_run: params.dry_run, approval_required: approvalRequired },
  });

  // The partial unique index allows one open run per device; a conflict inserts nothing.
  const inserted = await query(
    `INSERT INTO agent_commands (
       id, agent_device_id, command_type, command_params,
       requested_by, approval_required, approved_by, status
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [
      commandId, deviceId, MAINTENANCE_COMMAND, JSON.stringify({ dry_run: params.dry_run }),
      employeeId, approvalRequired, approvalRequired ? null : employeeId,
    ]
  );
  if (inserted.rows.length === 0) return busy();

  return {
    status: 200,
    body: {
      success: true,
      message: 'Command created',
      data: { command_id: commandId, status: 'pending', approval_required: approvalRequired },
    },
  };
}

/** Second-person approval or rejection of any command that waits for one. */
export async function decideCommand({ deviceId, commandId, employeeId, decision, reason }) {
  let note = null;
  try {
    note = sanitizeHint(reason);
  } catch (err) {
    if (err instanceof UpdateRuleError) return refuse(400, 'INVALID_REASON', 'reason must be a string');
    throw err;
  }

  await expireStaleCommands(deviceId);

  const { rows } = await query(
    `SELECT ac.command_type, ac.status, ac.approval_required, ac.approved_by, ac.requested_by,
            ad.maintenance_window_available
       FROM agent_commands ac
       JOIN agent_devices ad ON ad.id = ac.agent_device_id
      WHERE ac.id = $1 AND ac.agent_device_id = $2 AND ad.soft_delete = false`,
    [commandId, deviceId]
  );
  const command = rows[0];
  if (!command) return refuse(404, 'COMMAND_NOT_FOUND', 'Command not found');

  const isMaintenance = command.command_type === MAINTENANCE_COMMAND;
  // Approving any other command type needs what sending it needs.
  const permission = isMaintenance ? MAINTENANCE_PERMISSION : SEND_COMMANDS_PERMISSION;
  if (!(await permissionService.checkPermission(employeeId, permission))) {
    return refuse(403, 'PERMISSION_DENIED', 'Permission denied');
  }
  if (String(command.requested_by) === String(employeeId)) {
    return refuse(403, 'SELF_APPROVAL', 'Another person has to decide on your request.');
  }
  const waiting = command.status === 'pending' && command.approval_required === true && !command.approved_by;
  const decided = () => refuse(409, 'NOT_AWAITING_APPROVAL', 'This command is not waiting for approval.');
  if (!waiting) return decided();
  const approve = decision === 'approve';
  if (approve && isMaintenance && command.maintenance_window_available !== true) return unavailable();

  await appendAudit({
    actionType: approve ? 'agent_command.approve' : 'agent_command.reject',
    actorEmployeeId: employeeId,
    agentDeviceId: deviceId,
    payload: { command_id: commandId, command_type: command.command_type, reason: note },
  });

  // The WHERE clause repeats every condition so two simultaneous decisions cannot both win.
  const guard = `WHERE id = $1 AND agent_device_id = $2 AND status = 'pending'
        AND approval_required IS TRUE AND approved_by IS NULL`;
  const result = approve
    ? await query(
      `UPDATE agent_commands SET approved_by = $3, approved_at = NOW() ${guard} RETURNING id`,
      [commandId, deviceId, employeeId]
    )
    : await query(
      `UPDATE agent_commands SET status = 'cancelled', error_message = $3, completed_at = NOW()
        ${guard} RETURNING id`,
      [commandId, deviceId, note ? `rejected: ${note}` : 'rejected by approver']
    );
  if (result.rows.length === 0) return decided();
  if (!approve) await notifyCommandsFinished([commandId]);

  return { status: 200, body: { success: true, message: approve ? 'Command approved' : 'Command rejected' } };
}

/** Device rows -> payload with the staff-only fields (approver count looked up once, only if needed). */
export async function withMaintenancePayload(deviceRows, isEmployee) {
  let approvers = null;
  if (isEmployee && deviceRows.some((r) => r.maintenance_window_requires_approval === true)) {
    approvers = await permissionService.countEmployeesWithPermission(MAINTENANCE_PERMISSION);
  }
  return deviceRows.map((r) => withMaintenanceWindow(r, isEmployee, approvers));
}
