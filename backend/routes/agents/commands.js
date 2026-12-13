import express from 'express';
import { logger } from '../../utils/logger.js';
import { v4 as uuidv4 } from 'uuid';
import { query } from '../../config/database.js';
import { authenticateAgent, requireAgentMatch } from '../../middleware/agentAuthMiddleware.js';
import { authMiddleware, requireEmployee } from '../../middleware/authMiddleware.js';
import { websocketService } from '../../services/websocketService.js';
import { policySchedulerService } from '../../services/policySchedulerService.js';
import {
  normalizeProgressPayload,
  buildProgressWsMessage,
  buildStartedWsMessage,
  buildRebootCancelledWsMessage,
} from '../../utils/agentCommandPayloads.cjs';
import { validatePackageNames } from '../../utils/packageNames.js';
import { assertUpdateAllowed, blockedResponseBody } from '../../utils/updateRules.js';
import { MAINTENANCE_COMMAND, PICKUP_EXPIRY_MINUTES, hideFromClients } from '../../utils/maintenanceWindow.js';
import { expireStaleCommands, requestMaintenanceRun, decideCommand, notifyCommandsFinished } from '../../services/hostMaintenanceService.js';
import { SERVICE_RESTART_COMMAND, requestServiceRestart } from '../../utils/serviceRestart.js';
import { checkCommand, SEND_COMMANDS_PERMISSION } from '../../utils/commandPolicy.js';
import { permissionService } from '../../services/permissionService.js';

const router = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Expiry is housekeeping: a failure must never stop commands being listed or delivered. */
async function expireQuietly(deviceId) {
  try {
    await expireStaleCommands(deviceId);
  } catch (error) {
    logger.warn('Command expiry failed:', error.message);
  }
}

/** Long-poll tuning (exported so tests can shorten the interval). */
export const longPollTuning = { intervalMs: 1000, maxWaitSec: 25 };

/** `wait` query param -> whole seconds (0 = no long-poll), capped at longPollTuning.maxWaitSec. */
export function parseWaitSeconds(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return 0;
  const n = parseInt(raw.trim(), 10);
  return Math.min(n, longPollTuning.maxWaitSec);
}

/** agent_id -> waiter of the one long-poll currently waiting for that agent. */
const longPollWaiters = new Map();

/** Cancellable sleeper: `cancel()` ends the wait with an empty list, `close()` marks a dead connection. */
function createWaiter() {
  let timer = null;
  let wake = null;
  const w = {
    closed: false,
    cancelled: false,
    stopped: () => w.closed || w.cancelled,
    sleep: (ms) => new Promise((resolve) => {
      if (w.stopped()) return resolve();
      wake = resolve;
      timer = setTimeout(resolve, ms);
    }),
    _wakeNow() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (wake) wake();
      wake = null;
    },
    cancel() { w.cancelled = true; w._wakeNow(); },
    close() { w.closed = true; w._wakeNow(); },
  };
  return w;
}

/**
 * Claim in one statement, so a command rejected or expired at the same moment cannot be
 * flipped back to delivered. One that needs a second person is held until approved, and an
 * over-age maintenance run is never handed out even if the expiry above failed.
 */
async function claimPendingCommands(agentId) {
  const commandsResult = await query(
    `UPDATE agent_commands
     SET status = 'delivered', delivered_at = NOW()
     WHERE id IN (
       SELECT id FROM agent_commands
       WHERE agent_device_id = $1
         AND status = 'pending'
         AND (approval_required IS NOT TRUE OR approved_by IS NOT NULL)
         AND (command_type <> $2
              OR COALESCE(approved_at, created_at) >= NOW() - make_interval(mins => $3))
       ORDER BY created_at ASC
       LIMIT 10
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, command_type, command_params, requested_by, created_at`,
    [agentId, MAINTENANCE_COMMAND, PICKUP_EXPIRY_MINUTES]
  );
  // RETURNING has no guaranteed order.
  commandsResult.rows.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  return commandsResult.rows;
}

/** Return just-claimed commands to 'pending' (only ones still 'delivered' and not yet started). */
async function releaseUndelivered(rows) {
  if (!rows.length) return;
  try {
    await query(
      `UPDATE agent_commands SET status = 'pending', delivered_at = NULL
       WHERE id = ANY($1::uuid[]) AND status = 'delivered' AND started_at IS NULL`,
      [rows.map((r) => r.id)]
    );
  } catch (error) {
    logger.error('Release undelivered agent commands error:', error);
  }
}

/**
 * List Commands for Agent (Admin View)
 * GET /api/agents/:agent_id/commands/list
 *
 * Admins can view all commands for an agent
 */
router.get('/:agent_id/commands/list', authMiddleware, async (req, res) => {
  try {
    const { agent_id } = req.params;
    const { status } = req.query;
    const isEmployee = req.user.role !== 'customer' && req.user.role !== 'client';

    // Verify access to this agent
    let accessCheckQuery = `
      SELECT business_id FROM agent_devices
      WHERE id = $1 AND soft_delete = false
    `;
    const accessParams = [agent_id];

    if (!isEmployee) {
      accessCheckQuery += ' AND business_id = $2';
      accessParams.push(req.user.business_id);
    }

    const accessResult = await query(accessCheckQuery, accessParams);

    if (accessResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Agent not found or access denied',
        code: 'AGENT_NOT_FOUND'
      });
    }

    await expireQuietly(agent_id);

    // Build query for commands
    let queryText = `
      SELECT
        ac.id,
        ac.command_type,
        ac.command_params,
        ac.status,
        ac.requested_by,
        ac.approved_by,
        ac.approval_required,
        ac.exit_code,
        ac.stdout,
        ac.stderr,
        ac.error_message,
        ac.created_at,
        ac.sent_at,
        ac.started_at,
        ac.completed_at,
        e.first_name || ' ' || e.last_name as requested_by_name
      FROM agent_commands ac
      LEFT JOIN employees e ON ac.requested_by = e.id
      WHERE ac.agent_device_id = $1
    `;

    const params = [agent_id];
    let paramIndex = 2;

    // Filter by status if provided
    if (status) {
      queryText += ` AND ac.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    queryText += ' ORDER BY ac.created_at DESC LIMIT 100';

    const commandsResult = await query(queryText, params);

    const commands = isEmployee ? commandsResult.rows : hideFromClients(commandsResult.rows);

    res.json({
      success: true,
      data: {
        commands,
        count: commands.length
      }
    });

  } catch (error) {
    logger.error('Get agent commands list error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch agent commands',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Get Pending Commands for Agent
 * GET /api/agents/:agent_id/commands
 *
 * Agent polls for commands to execute. Optional `?wait=N` (seconds, capped at 25)
 * long-polls: re-checks about once a second and answers as soon as a command is claimed.
 */
router.get('/:agent_id/commands', authenticateAgent, requireAgentMatch, async (req, res) => {
  let waiter = null;
  try {
    const { agent_id } = req.params;
    const waitSeconds = parseWaitSeconds(req.query?.wait);

    await expireQuietly(agent_id);

    if (waitSeconds > 0) {
      // One waiting request per agent: a newer poll ends the older one with an empty list.
      const previous = longPollWaiters.get(agent_id);
      if (previous) previous.cancel();
      waiter = createWaiter();
      longPollWaiters.set(agent_id, waiter);
      res.on('close', () => waiter.close());
    }

    let rows = await claimPendingCommands(agent_id);
    if (waiter) {
      const deadline = Date.now() + waitSeconds * 1000;
      while (rows.length === 0 && !waiter.stopped() && Date.now() < deadline) {
        await waiter.sleep(Math.min(longPollTuning.intervalMs, Math.max(0, deadline - Date.now())));
        // Checked right before each claim: never mark commands delivered for a dead connection.
        if (waiter.stopped()) break;
        rows = await claimPendingCommands(agent_id);
      }
      if (waiter.closed) {
        // The agent hung up while a claim was in flight: nobody received these, so hand them
        // back instead of leaving them 'delivered' and never run.
        await releaseUndelivered(rows);
        return;
      }
    }

    if (res.writableEnded || res.destroyed) return;
    res.json({
      success: true,
      data: {
        commands: rows.map(cmd => ({
          id: cmd.id,
          command_type: cmd.command_type,
          payload: cmd.command_params,
          requested_at: cmd.created_at
        }))
      }
    });

  } catch (error) {
    logger.error('Get agent commands error:', error);
    if (res.writableEnded || res.destroyed) return;
    res.status(500).json({
      success: false,
      message: 'Failed to fetch commands',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  } finally {
    if (waiter && longPollWaiters.get(req.params.agent_id) === waiter) {
      longPollWaiters.delete(req.params.agent_id);
    }
  }
});

/**
 * Submit Command Result
 * POST /api/agents/:agent_id/commands/:command_id/result
 *
 * Agent reports that it has started executing a command. Updates the
 * row's started_at + status='executing' and broadcasts an
 * agent.command.progress websocket event so the dashboard modal can
 * flip from "Waiting for the agent to pick it up" to "Update running…"
 * without waiting for the final result. Best-effort: a stale row or a
 * delivery race shouldn't block the agent — we 200 either way.
 */
router.post('/:agent_id/commands/:command_id/started', authenticateAgent, requireAgentMatch, async (req, res) => {
  try {
    const { agent_id, command_id } = req.params;
    await query(
      `UPDATE agent_commands
       SET status = 'executing', started_at = NOW()
       WHERE id = $1 AND agent_device_id = $2 AND status IN ('pending', 'delivered')`,
      [command_id, agent_id]
    );
    try {
      const cmdRow = await query(
        `SELECT command_type, requested_by FROM agent_commands WHERE id = $1`,
        [command_id]
      );
      const message = buildStartedWsMessage({
        command_id,
        agent_id,
        command_type: cmdRow.rows[0]?.command_type,
      });
      websocketService.broadcastToAdmins(message);
      const requestedBy = cmdRow.rows[0]?.requested_by;
      if (requestedBy) websocketService.broadcastToUser(requestedBy, message);
    } catch (wsErr) {
      logger.error('agent.command.progress broadcast failed:', wsErr);
    }
    res.json({ success: true });
  } catch (error) {
    logger.error('Command started notification error:', error);
    // Don't 5xx the agent — this endpoint is informational.
    res.json({ success: false, message: error?.message });
  }
});

/**
 * Agent posts progress for a long-running command (currently used
 * by the Windows Update flow which can run 10+ minutes). Stores the
 * latest tick on agent_commands.result_payload.progress so a
 * dashboard that opens mid-install can pull it from the row, and
 * broadcasts an agent.command.progress websocket event so any
 * dashboard already viewing the modal updates in real time.
 *
 * Best-effort like /started — we never 5xx the agent on failures
 * since the install continues regardless of whether progress
 * updates land.
 */
router.post('/:agent_id/commands/:command_id/progress', authenticateAgent, requireAgentMatch, async (req, res) => {
  try {
    const { agent_id, command_id } = req.params;
    const progress = normalizeProgressPayload(req.body);

    // No agent_commands.result_payload column exists in this schema —
    // we used to write progress JSONB there but the writes silently
    // 5xx'd. The dashboard observes progress via the websocket
    // broadcast below, which is the path the UpdatePackageDialog
    // actually subscribes to. If a refresh-after-mount source of
    // truth is needed later, add a result_payload JSONB column via
    // migration first.
    void progress;

    try {
      const cmdRow = await query(
        `SELECT command_type, requested_by FROM agent_commands WHERE id = $1`,
        [command_id]
      );
      const wsMessage = buildProgressWsMessage({
        command_id,
        agent_id,
        command_type: cmdRow.rows[0]?.command_type,
        progress,
      });
      websocketService.broadcastToAdmins(wsMessage);
      const requestedBy = cmdRow.rows[0]?.requested_by;
      if (requestedBy) websocketService.broadcastToUser(requestedBy, wsMessage);
    } catch (wsErr) {
      logger.error('agent.command.progress broadcast failed:', wsErr);
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Command progress notification error:', error);
    res.json({ success: false, message: error?.message });
  }
});

/**
 * POST /api/agents/:agent_id/commands/:command_id/reboot-cancelled
 *
 * Agent reports that a previously-scheduled reboot was cancelled at
 * the host (e.g. user ran `shutdown -c` on Linux/macOS or `shutdown
 * /a` on Windows). The agent detects this by waking up after the
 * scheduled delay + 30s grace and finding itself still alive — the
 * host clearly didn't reboot, so a human cancelled.
 *
 * We mark the command row as 'failed' with a 'cancelled-by-user'
 * status, and broadcast an agent.command.progress event with
 * stage='cancelled' so the dashboard can flip the per-row "Reboot
 * scheduled" badge to "Reboot cancelled".
 *
 * Best-effort like /started + /progress — never 5xx the agent.
 */
router.post('/:agent_id/commands/:command_id/reboot-cancelled', authenticateAgent, requireAgentMatch, async (req, res) => {
  try {
    const { agent_id, command_id } = req.params;
    const { detected_at, source } = req.body || {};
    // 'host' = user ran shutdown -c at the host; 'admin' = the
    // dashboard issued a cancel_reboot command. Either way the
    // command_id row's status flips to 'cancelled' and a
    // websocket fires.
    const cancellationSource = source === 'admin' ? 'admin' : 'host';
    // No result_payload JSONB column in this schema — record the
    // cancellation source/timestamp in stdout (free-form text)
    // alongside flipping status. The dashboard learns about the
    // cancellation via the websocket broadcast below; this is just
    // an audit trail on the row.
    await query(
      `UPDATE agent_commands
       SET status = 'cancelled',
           completed_at = NOW(),
           stdout = COALESCE(stdout, '') ||
                    E'\n[reboot-cancelled] source=' || $1 ||
                    E'\n[reboot-cancelled] detected_at=' || $2
       WHERE id = $3 AND agent_device_id = $4`,
      [cancellationSource, detected_at || new Date().toISOString(), command_id, agent_id]
    );
    try {
      const cmdRow = await query(
        `SELECT requested_by FROM agent_commands WHERE id = $1`,
        [command_id]
      );
      const message = buildRebootCancelledWsMessage({
        command_id,
        agent_id,
        detected_at,
        source: cancellationSource,
      });
      websocketService.broadcastToAdmins(message);
      const requestedBy = cmdRow.rows[0]?.requested_by;
      if (requestedBy) websocketService.broadcastToUser(requestedBy, message);
    } catch (wsErr) {
      logger.error('reboot-cancelled broadcast failed:', wsErr);
    }
    res.json({ success: true });
  } catch (error) {
    logger.error('reboot-cancelled notification error:', error);
    res.json({ success: false, message: error?.message });
  }
});

/**
 * Agent submits execution result for a command
 */
router.post('/:agent_id/commands/:command_id/result', authenticateAgent, requireAgentMatch, async (req, res) => {
  try {
    const { agent_id, command_id } = req.params;
    const { status, result, error } = req.body;

    if (!status) {
      return res.status(400).json({
        success: false,
        message: 'Missing required field: status',
        code: 'MISSING_STATUS'
      });
    }

    // Validate status. `completed_with_failures` is the partial-success
    // case (e.g. update_packages where some packages succeeded and some
    // failed) — distinct from outright `failed` so the dashboard can
    // render it differently.
    if (!['completed', 'completed_with_failures', 'failed'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status. Must be "completed", "completed_with_failures", or "failed"',
        code: 'INVALID_STATUS'
      });
    }

    // Update command status
    await query(
      `UPDATE agent_commands
       SET status = $1,
           stdout = $2,
           error_message = $3,
           completed_at = NOW()
       WHERE id = $4 AND agent_device_id = $5`,
      [status, result ? JSON.stringify(result) : null, error, command_id, agent_id]
    );

    // Update policy execution history if this command is related to a policy
    await policySchedulerService.updateExecutionHistory(
      command_id,
      status,
      result,
      error
    );

    // Scheduled-run bookkeeping and failure alert for maintenance runs (no-op for other commands).
    await notifyCommandsFinished([command_id]);

    // Push to whoever's currently watching the dashboard so the modal
    // flips from "running" to "done" the moment the agent finishes.
    // We hit BOTH (a) admin sockets (any logged-in employee) AND
    // (b) the specific requester's socket if the requester is a
    // client — clients aren't in adminSockets so they'd otherwise
    // miss the event. Idempotent: a single connected admin who
    // happens to also be the requester only sees one event because
    // adminSockets and connectedUsers are tracked under different
    // socket sets.
    try {
      const cmdRow = await query(
        `SELECT command_type, requested_by FROM agent_commands WHERE id = $1`,
        [command_id]
      );
      const message = {
        type: 'agent.command.completed',
        data: {
          command_id,
          agent_id,
          command_type: cmdRow.rows[0]?.command_type,
          status,
          result,
          error,
          completed_at: new Date().toISOString(),
        },
      };
      websocketService.broadcastToAdmins(message);
      const requestedBy = cmdRow.rows[0]?.requested_by;
      if (requestedBy) {
        websocketService.broadcastToUser(requestedBy, message);
      }
    } catch (wsErr) {
      // Never let websocket failure block the result write — the row
      // is already persisted; the dashboard will catch up on next poll.
      logger.error('agent.command.completed broadcast failed:', wsErr);
    }

    res.json({
      success: true,
      message: 'Command result received'
    });

  } catch (error) {
    logger.error('Command result submission error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to submit command result',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Create Remote Command
 * POST /api/agents/:agent_id/commands
 *
 * Creates a command for the agent to execute. Authorized for:
 *   - Employees: any agent in the system (MSP admins / technicians)
 *   - Clients (business owners / agent owners): only agents in their
 *     own business (they can manage their own devices)
 *
 * Mirrors the access pattern used by GET /:agent_id/commands/list
 * above. The /commands route was originally employee-only; opened up
 * to clients in 2026-04-25 so the device owner can trigger
 * update_packages from the agent-magic-link dashboard view.
 */
router.post('/:agent_id/commands', authMiddleware, async (req, res) => {
  try {
    const { agent_id } = req.params;
    const { command_type, command_params, requires_approval } = req.body;
    // Account type first: a client account is a client whatever its role is called.
    const isEmployee = req.user.userType !== 'client'
      && req.user.role !== 'customer' && req.user.role !== 'client';

    if (!command_type) {
      return res.status(400).json({
        success: false,
        message: 'Missing required field: command_type',
        code: 'MISSING_COMMAND_TYPE'
      });
    }

    // Host maintenance window: staff only, its own permission, approval decided by the host.
    if (command_type === MAINTENANCE_COMMAND) {
      if (!isEmployee) {
        return res.status(403).json({ success: false, message: 'Permission denied', code: 'PERMISSION_DENIED' });
      }
      const outcome = await requestMaintenanceRun({
        deviceId: agent_id, params: command_params, employeeId: req.user.id
      });
      return res.status(outcome.status).json(outcome.body);
    }

    // Service restart: staff only, its own permission and per-device switch; the name is rebuilt.
    if (command_type === SERVICE_RESTART_COMMAND) {
      if (!isEmployee) {
        return res.status(403).json({ success: false, message: 'Permission denied', code: 'PERMISSION_DENIED' });
      }
      const outcome = await requestServiceRestart({ deviceId: agent_id, params: command_params, employeeId: req.user.id });
      return res.status(outcome.status).json(outcome.body);
    }

    // update_packages: package names end up in argv of a root/SYSTEM agent
    // process. Validate at enqueue time (the agent re-validates too) and never
    // store names that were not validated.
    let paramsToStore = command_params;
    if (command_type === 'update_packages') {
      if (!command_params || typeof command_params !== 'object' || Array.isArray(command_params)) {
        return res.status(400).json({
          success: false,
          message: 'command_params must be an object for update_packages',
          code: 'INVALID_COMMAND_PARAMS'
        });
      }
      if (command_params.scope === 'selected') {
        const check = validatePackageNames(command_params.manager, command_params.packages);
        if (!check.ok) {
          return res.status(400).json({
            success: false,
            message: `Invalid package names: ${check.error}`,
            code: 'INVALID_PACKAGE_NAMES'
          });
        }
      } else {
        paramsToStore = { ...command_params, packages: [] };
      }
    }

    // Which types this caller may queue at all; client parameters are rebuilt, not trusted.
    const policy = checkCommand({ commandType: command_type, params: paramsToStore, isEmployee });
    if (!policy.ok) {
      return res.status(policy.status).json({ success: false, message: policy.message, code: policy.code });
    }
    paramsToStore = policy.params;
    if (isEmployee && !(await permissionService.checkPermission(req.user.id, SEND_COMMANDS_PERMISSION))) {
      return res.status(403).json({ success: false, message: 'Permission denied', code: 'PERMISSION_DENIED' });
    }
    // A second-person approval is a staff choice; a client's request is never left waiting.
    const needsApproval = isEmployee && requires_approval === true;

    // Verify agent exists. For non-employees we additionally constrain
    // to agents in the requester's own business so a client can only
    // act on their own devices.
    let accessQuery = 'SELECT id, business_id FROM agent_devices WHERE id = $1 AND soft_delete = false';
    const accessParams = [agent_id];
    if (!isEmployee) {
      accessQuery += ' AND business_id = $2';
      accessParams.push(req.user.business_id);
    }
    const agentResult = await query(accessQuery, accessParams);

    if (agentResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Agent not found or access denied',
        code: 'AGENT_NOT_FOUND'
      });
    }

    // Per-device package update rules (admin-configured): refuse before queueing.
    if (command_type === 'update_packages') {
      const decision = await assertUpdateAllowed(agent_id, command_params.manager);
      if (!decision.allowed) {
        return res.status(409).json(blockedResponseBody(decision));
      }
    }

    const commandId = uuidv4();
    const employeeId = req.user.id;

    // Create command
    await query(
      `INSERT INTO agent_commands (
        id,
        agent_device_id,
        command_type,
        command_params,
        requested_by,
        approval_required,
        approved_by,
        status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        commandId,
        agent_id,
        command_type,
        paramsToStore ? JSON.stringify(paramsToStore) : null,
        employeeId,
        needsApproval,
        needsApproval ? null : employeeId, // Auto-approve if not required
        'pending'
      ]
    );

    res.json({
      success: true,
      message: 'Command created',
      data: {
        command_id: commandId,
        status: 'pending'
      }
    });

  } catch (error) {
    logger.error('Create command error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create command',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Second-person decision on a command waiting for approval.
 * POST /api/agents/:agent_id/commands/:command_id/(approve|reject)
 */
const decisionHandler = (decision) => async (req, res) => {
  try {
    const { agent_id, command_id } = req.params;
    if (!UUID_RE.test(agent_id) || !UUID_RE.test(command_id)) {
      return res.status(400).json({ success: false, message: 'Invalid id', code: 'INVALID_ID' });
    }
    const outcome = await decideCommand({
      deviceId: agent_id,
      commandId: command_id,
      employeeId: req.user.id,
      decision,
      reason: req.body?.reason
    });
    return res.status(outcome.status).json(outcome.body);
  } catch (error) {
    logger.error(`Command ${decision} error:`, error);
    return res.status(500).json({ success: false, message: `Failed to ${decision} command` });
  }
};

router.post('/:agent_id/commands/:command_id/approve', authMiddleware, requireEmployee, decisionHandler('approve'));
router.post('/:agent_id/commands/:command_id/reject', authMiddleware, requireEmployee, decisionHandler('reject'));

export default router;
