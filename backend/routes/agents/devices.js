import express from 'express';
import { logger } from '../../utils/logger.js';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import { query } from '../../config/database.js';
import { authenticateAgent } from '../../middleware/agentAuthMiddleware.js';
import { authMiddleware, requireEmployee } from '../../middleware/authMiddleware.js';
import meshcentralService from '../../services/meshcentralService.js';
import { createMetricsHistoryHandler } from './metricsHistory.js';
import { withRdp } from '../../utils/rdpReady.js';
import { withMaintenancePayload } from '../../services/hostMaintenanceService.js';
import { validate as isUuid } from 'uuid';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import * as actionAudit from '../../services/actionAuditService.js';
import { withServiceRestart, setServiceRestartEnabled, setServiceAutoRestartEnabled, SERVICE_RESTART_PERMISSION, SERVICE_AUTO_RESTART_PERMISSION } from '../../utils/serviceRestart.js';
import { sanitizeBlockedManagers, sanitizeHint, withUpdateRules, UpdateRuleError } from '../../utils/updateRules.js';

const router = express.Router();

// Individual-type businesses have exactly one human; show their name even if
// no user is flagged is_primary_contact (prefer the flagged one, else earliest).
// Non-individual businesses match no row, so the names stay NULL.
export const INDIVIDUAL_CONTACT_JOIN = `LEFT JOIN LATERAL (
        SELECT u2.first_name, u2.last_name
        FROM users u2
        WHERE b.is_individual = true AND u2.business_id = b.id
        ORDER BY u2.is_primary_contact DESC NULLS LAST, u2.created_at ASC
        LIMIT 1
      ) u ON true`;

/**
 * Create Registration Token (Employee Only)
 * POST /api/agents/registration-tokens
 *
 * Generates a one-time registration token for agent deployment
 */
router.post('/registration-tokens', authMiddleware, requireEmployee, async (req, res) => {
  try {
    const { business_id, service_location_id, expires_in_hours } = req.body;

    if (!business_id) {
      return res.status(400).json({
        success: false,
        message: 'Missing required field: business_id',
        code: 'MISSING_BUSINESS_ID'
      });
    }

    // Verify employee has access to this business
    const employeeId = req.user.id;

    // The token binds a business to a service location at registration
    // time, so the location must belong to that business — otherwise the
    // newly registered device shows another business's address.
    if (service_location_id) {
      if (!isUuid(String(service_location_id))) {
        return res.status(400).json({
          success: false,
          message: 'Invalid service location id',
          code: 'INVALID_SERVICE_LOCATION'
        });
      }
      const locCheck = await query(
        'SELECT business_id FROM service_locations WHERE id = $1',
        [service_location_id]
      );
      if (locCheck.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Service location not found',
          code: 'LOCATION_NOT_FOUND'
        });
      }
      if (locCheck.rows[0].business_id !== business_id) {
        return res.status(400).json({
          success: false,
          message: 'Service location belongs to a different business',
          code: 'LOCATION_BUSINESS_MISMATCH'
        });
      }
    }

    // Generate secure random token
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + (expires_in_hours || 24));

    // Create registration token
    const tokenResult = await query(
      `INSERT INTO agent_registration_tokens (
        id,
        token,
        business_id,
        service_location_id,
        created_by,
        expires_at
      ) VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, token, expires_at`,
      [uuidv4(), token, business_id, service_location_id || null, employeeId, expiresAt]
    );

    res.json({
      success: true,
      message: 'Registration token created',
      data: tokenResult.rows[0]
    });

  } catch (error) {
    logger.error('Create registration token error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create registration token',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * List Agents (RBAC Filtered)
 * GET /api/agents
 *
 * Customers see only their business's agents
 * Employees see all agents across all businesses
 */
router.get('/', authMiddleware, async (req, res) => {
  try {
    const { business_id, service_location_id, status } = req.query;
    const isEmployee = req.user.role !== 'customer' && req.user.role !== 'client';

    let queryText = `
      SELECT
        ad.id,
        ad.business_id,
        ad.service_location_id,
        ad.device_name,
        ad.device_type,
        ad.os_type,
        ad.os_version,
        ad.status,
        ad.last_heartbeat,
        ad.monitoring_enabled,
        ad.is_active,
        ad.agent_version,
        ad.remote_control_enabled,
        ad.display_server,
        ad.xauth_status,
        ad.compositor,
        ad.rdp_listening,
        ad.tailscale_up,
        ad.tailscale_ip,
        ad.tailscale_name,
        ad.blocked_update_managers,
        ad.update_block_hint,
        ad.containers_detected,
        ad.maintenance_window_available,
        ad.maintenance_window_dry_run,
        ad.maintenance_window_requires_approval,
        ad.service_restart_enabled,
        ad.auto_restart_enabled,
        ad.created_at,
        b.business_name,
        b.is_individual,
        u.first_name as individual_first_name,
        u.last_name as individual_last_name,
        sl.location_name,
        sl.street_address_1 as location_street,
        sl.street_address_2 as location_street2,
        sl.city as location_city,
        sl.state as location_state,
        sl.zip_code as location_zip,
        sl.country as location_country,
        -- Pending action commands surfaced for the dashboard so the
        -- "Update in progress" / "Reboot scheduled" badges survive
        -- a page refresh. We only include actionable types here
        -- (install_update, reboot_host) and only the most recent
        -- still-in-flight row per type — older rows aren't relevant
        -- once the agent has moved on. requested_at is included so
        -- the UI can render "scheduled at HH:MM".
        (
          SELECT COALESCE(json_agg(row_to_json(p)), '[]'::json)
          FROM (
            SELECT DISTINCT ON (command_type)
              id AS command_id,
              command_type,
              status,
              created_at AS requested_at,
              command_params
            FROM agent_commands
            WHERE agent_device_id = ad.id
              AND command_type IN ('install_update', 'reboot_host')
              AND status IN ('pending', 'delivered', 'executing')
            ORDER BY command_type, created_at DESC
          ) p
        ) AS pending_action_commands,
        -- Latest patch / package-update counts pulled from the
        -- most-recent agent_metrics row. Surfaced so the
        -- AgentDashboard can filter by "Has OS patches" / "Has
        -- package updates" / "Has distro upgrade" without the
        -- frontend having to hit the per-agent metrics endpoint
        -- for every row.
        (
          SELECT row_to_json(latest)
          FROM (
            SELECT
              COALESCE(am.patches_available, 0) AS os_patches,
              COALESCE(am.security_patches_available, 0) AS os_security_patches,
              COALESCE(am.patches_require_reboot, false) AS os_patches_reboot,
              COALESCE(am.package_managers_outdated, 0) AS package_updates,
              COALESCE(am.homebrew_outdated, 0) AS homebrew_outdated,
              COALESCE(am.npm_outdated, 0) AS npm_outdated,
              COALESCE(am.pip_outdated, 0) AS pip_outdated,
              COALESCE(am.mas_outdated, 0) AS mas_outdated,
              (am.distro_upgrade IS NOT NULL) AS distro_upgrade_available,
              -- NULL (older agents without the flag) trusts the values;
              -- explicit false means the scan is unknown, never clean.
              COALESCE(am.patch_scan_ok, true) AS patch_scan_ok,
              am.patch_scan_at AS patch_scan_at,
              COALESCE(am.update_service_stuck, false) AS update_service_stuck,
              am.collected_at AS observed_at
            FROM agent_metrics am
            WHERE am.agent_device_id = ad.id
            ORDER BY am.collected_at DESC
            LIMIT 1
          ) latest
        ) AS patch_summary
      FROM agent_devices ad
      LEFT JOIN businesses b ON ad.business_id = b.id
      ${INDIVIDUAL_CONTACT_JOIN}
      LEFT JOIN service_locations sl ON ad.service_location_id = sl.id AND sl.business_id = ad.business_id
      WHERE ad.soft_delete = false
    `;

    const params = [];
    let paramIndex = 1;

    // RBAC filtering
    if (!isEmployee) {
      // Customers can only see their own business's agents
      queryText += ` AND ad.business_id = $${paramIndex}`;
      params.push(req.user.business_id);
      paramIndex++;
    }

    // Additional filters
    if (business_id && isEmployee) {
      queryText += ` AND ad.business_id = $${paramIndex}`;
      params.push(business_id);
      paramIndex++;
    }

    if (service_location_id) {
      queryText += ` AND ad.service_location_id = $${paramIndex}`;
      params.push(service_location_id);
      paramIndex++;
    }

    if (status) {
      queryText += ` AND ad.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    queryText += ' ORDER BY ad.created_at DESC';

    const result = await query(queryText, params);

    res.json({
      success: true,
      data: {
        agents: (await withMaintenancePayload(result.rows, isEmployee))
          .map(r => withServiceRestart(withUpdateRules(withRdp(r, isEmployee), isEmployee), isEmployee)),
        count: result.rows.length
      }
    });

  } catch (error) {
    logger.error('List agents error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch agents',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Get Policies Assigned to Agent
 * GET /api/agents/:agent_id/policies
 *
 * Returns all policies assigned to a specific agent (direct + business-level)
 */
router.get('/:agent_id/policies', authMiddleware, async (req, res) => {
  try {
    const { agent_id } = req.params;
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

    const agent = accessResult.rows[0];

    // Get all policies assigned to this agent (both direct and business-level)
    const policiesResult = await query(
      `SELECT DISTINCT
        p.id,
        p.policy_name,
        p.description,
        p.policy_type,
        p.execution_mode,
        p.schedule_cron,
        p.enabled,
        s.script_name,
        pa.id as assignment_id,
        pa.assigned_at,
        CASE
          WHEN pa.agent_device_id IS NOT NULL THEN 'direct'
          WHEN pa.business_id IS NOT NULL THEN 'business'
          ELSE 'unknown'
        END as assignment_type,
        e.first_name || ' ' || e.last_name as assigned_by_name
       FROM policy_assignments pa
       INNER JOIN automation_policies p ON pa.policy_id = p.id
       LEFT JOIN automation_scripts s ON p.script_id = s.id
       LEFT JOIN employees e ON pa.assigned_by = e.id
       WHERE (pa.agent_device_id = $1 OR pa.business_id = $2)
         AND p.enabled = true
       ORDER BY pa.assigned_at DESC`,
      [agent_id, agent.business_id]
    );

    res.json({
      success: true,
      data: {
        policies: policiesResult.rows,
        count: policiesResult.rows.length
      }
    });

  } catch (error) {
    logger.error('Get agent policies error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch agent policies',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Get Agent Details (RBAC Filtered)
 * GET /api/agents/:agent_id
 *
 * Returns detailed information about a specific agent
 */
router.get('/:agent_id', authMiddleware, async (req, res) => {
  try {
    const { agent_id } = req.params;
    const isEmployee = req.user.role !== 'customer' && req.user.role !== 'client';

    let queryText = `
      SELECT
        ad.*,
        b.business_name,
        b.is_individual,
        u.first_name as individual_first_name,
        u.last_name as individual_last_name,
        sl.location_name,
        sl.street_address_1 as location_street,
        sl.street_address_2 as location_street2,
        sl.city as location_city,
        sl.state as location_state,
        sl.zip_code as location_zip,
        sl.country as location_country,
        e.first_name || ' ' || e.last_name as created_by_name
      FROM agent_devices ad
      LEFT JOIN businesses b ON ad.business_id = b.id
      ${INDIVIDUAL_CONTACT_JOIN}
      LEFT JOIN service_locations sl ON ad.service_location_id = sl.id AND sl.business_id = ad.business_id
      LEFT JOIN employees e ON ad.created_by = e.id
      WHERE ad.id = $1 AND ad.soft_delete = false
    `;

    const params = [agent_id];

    // RBAC filtering
    if (!isEmployee) {
      // For clients: Check if this is a trial agent owned by the user OR a regular agent in their business
      queryText += ' AND (ad.trial_user_id = $2 OR ad.business_id = $3)';
      params.push(req.user.id);
      params.push(req.user.business_id);
    }

    const result = await query(queryText, params);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Agent not found or access denied',
        code: 'AGENT_NOT_FOUND'
      });
    }

    res.json({
      success: true,
      data: withServiceRestart(withUpdateRules(withRdp((await withMaintenancePayload(result.rows, isEmployee))[0], isEmployee), isEmployee), isEmployee)
    });

  } catch (error) {
    logger.error('Get agent details error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch agent details',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Save per-device package update rules (employee + permission gated).
 * PUT /api/agents/:agent_id/update-rules
 * body: { blocked_update_managers: string[], update_block_hint?: string|null }
 * Enforced at update_packages enqueue time (routes/agents/commands.js).
 */
export async function updateRulesHandler(req, res) {
  try {
    const { agent_id } = req.params;
    if (!isUuid(String(agent_id))) {
      return res.status(400).json({ success: false, message: 'Invalid agent id', code: 'INVALID_AGENT_ID' });
    }
    const body = req.body || {};
    let managers;
    let hint;
    try {
      managers = sanitizeBlockedManagers(body.blocked_update_managers);
      hint = sanitizeHint(body.update_block_hint);
    } catch (e) {
      if (e instanceof UpdateRuleError) {
        return res.status(400).json({ success: false, message: e.message, code: 'INVALID_UPDATE_RULES' });
      }
      throw e;
    }

    const before = await query(
      `SELECT id, business_id, device_name, blocked_update_managers, update_block_hint
       FROM agent_devices WHERE id = $1 AND soft_delete = false`,
      [agent_id]
    );
    if (before.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Agent not found', code: 'AGENT_NOT_FOUND' });
    }
    const prev = before.rows[0];

    await query(
      `UPDATE agent_devices
       SET blocked_update_managers = $2, update_block_hint = $3, updated_at = NOW()
       WHERE id = $1`,
      [agent_id, managers, hint]
    );

    try {
      await actionAudit.append({
        actionType: 'device.update_rules.modify',
        actorEmployeeId: req.user.id,
        actorBusinessId: prev.business_id,
        agentDeviceId: agent_id,
        payload: {
          device_name: prev.device_name,
          before: { blocked_update_managers: prev.blocked_update_managers, update_block_hint: prev.update_block_hint },
          after: { blocked_update_managers: managers, update_block_hint: hint }
        },
        sourceIp: req.ip,
        userAgent: req.headers?.['user-agent'] || null
      });
    } catch (auditErr) {
      // The audit trail is mandatory for rule changes: undo the write.
      await query(
        'UPDATE agent_devices SET blocked_update_managers = $2, update_block_hint = $3 WHERE id = $1',
        [agent_id, prev.blocked_update_managers, prev.update_block_hint]
      );
      throw auditErr;
    }

    return res.json({
      success: true,
      data: { blockedUpdateManagers: managers, updateBlockHint: hint }
    });
  } catch (error) {
    logger.error('Update device update-rules error:', error);
    return res.status(500).json({ success: false, message: 'Failed to save update rules' });
  }
}

router.put(
  '/:agent_id/update-rules',
  authMiddleware,
  requireEmployee,
  requirePermission('modify.device_update_rules.enable'),
  updateRulesHandler
);

/**
 * Switch service restart on or off for one device (staff + execute.service_restart.enable).
 * PUT /api/agents/:agent_id/service-restart   body: { enabled: boolean }
 */
router.put(
  '/:agent_id/service-restart',
  authMiddleware,
  requireEmployee,
  requirePermission(SERVICE_RESTART_PERMISSION),
  async (req, res) => {
    try {
      if (!isUuid(String(req.params.agent_id))) {
        return res.status(400).json({ success: false, message: 'Invalid agent id', code: 'INVALID_AGENT_ID' });
      }
      const outcome = await setServiceRestartEnabled({
        deviceId: req.params.agent_id, enabled: req.body?.enabled, employeeId: req.user.id,
        sourceIp: req.ip, userAgent: req.headers?.['user-agent'] || null
      });
      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      logger.error('Service restart switch error:', error);
      return res.status(500).json({ success: false, message: 'Failed to save setting' });
    }
  }
);

/**
 * Switch automatic service restart on or off for one device (staff + modify.service_auto_restart.enable).
 * PUT /api/agents/:agent_id/service-auto-restart   body: { enabled: boolean }
 */
router.put(
  '/:agent_id/service-auto-restart',
  authMiddleware,
  requireEmployee,
  requirePermission(SERVICE_AUTO_RESTART_PERMISSION),
  async (req, res) => {
    try {
      if (!isUuid(String(req.params.agent_id))) {
        return res.status(400).json({ success: false, message: 'Invalid agent id', code: 'INVALID_AGENT_ID' });
      }
      const outcome = await setServiceAutoRestartEnabled({
        deviceId: req.params.agent_id, enabled: req.body?.enabled, employeeId: req.user.id,
        sourceIp: req.ip, userAgent: req.headers?.['user-agent'] || null
      });
      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      logger.error('Service auto-restart switch error:', error);
      return res.status(500).json({ success: false, message: 'Failed to save setting' });
    }
  }
);

/**
 * Deactivate Agent
 * PUT /api/agents/:agent_id/deactivate
 *
 * Deactivates an agent (sets is_active = false)
 * Device remains in the client's device list but shows as inactive
 * Inactive devices do not count toward subscription device limits
 */
router.put('/:agent_id/deactivate', authMiddleware, async (req, res) => {
  try {
    const { agent_id } = req.params;
    const isEmployee = req.user.role !== 'customer' && req.user.role !== 'client';

    logger.debug(`⏸️  DEACTIVATE agent request: agent_id=${agent_id}, user_id=${req.user.id}, role=${req.user.role}`);

    // Verify ownership/access to this agent
    let accessCheckQuery = `
      SELECT ad.id, ad.business_id, ad.device_name, ad.trial_user_id, ad.is_trial, ad.is_active
      FROM agent_devices ad
      WHERE ad.id = $1 AND ad.soft_delete = false
    `;
    const accessParams = [agent_id];

    if (!isEmployee) {
      // For clients: Check if this is a trial agent owned by the user OR a regular agent in their business
      accessCheckQuery += ' AND (ad.trial_user_id = $2 OR ad.business_id = $3)';
      accessParams.push(req.user.id);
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

    const agent = accessResult.rows[0];

    // Deactivate the agent (set is_active = false, but keep soft_delete = false so it stays in list)
    await query(
      `UPDATE agent_devices
       SET is_active = false,
           status = 'offline',
           updated_at = NOW()
       WHERE id = $1`,
      [agent_id]
    );

    logger.debug(`⏸️  Agent deactivated: ${agent.device_name} (${agent_id}) by user ${req.user.email}`);

    res.json({
      success: true,
      message: 'Agent deactivated successfully',
      data: {
        agent_id: agent_id,
        device_name: agent.device_name
      }
    });

  } catch (error) {
    logger.error('Deactivate agent error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to deactivate agent',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Remove Agent (Soft Delete)
 * DELETE /api/agents/:agent_id
 *
 * Soft deletes an agent (sets is_active = false AND soft_delete = true)
 * This hides the device from the client's device list but preserves all records
 * Clients can only soft delete their own business's agents
 * Employees can access admin tools for permanent deletion if needed
 */
router.delete('/:agent_id', authMiddleware, async (req, res) => {
  try {
    const { agent_id } = req.params;
    const isEmployee = req.user.role !== 'customer' && req.user.role !== 'client';

    logger.debug(`🗑️  DELETE agent request: agent_id=${agent_id}, user_id=${req.user.id}, role=${req.user.role}, business_id=${req.user.business_id}`);

    // Verify ownership/access to this agent
    let accessCheckQuery = `
      SELECT ad.id, ad.business_id, ad.device_name, ad.trial_user_id, ad.is_trial, ad.is_active
      FROM agent_devices ad
      WHERE ad.id = $1 AND ad.soft_delete = false
    `;
    const accessParams = [agent_id];

    if (!isEmployee) {
      // For clients: Check if this is a trial agent owned by the user OR a regular agent in their business
      accessCheckQuery += ' AND (ad.trial_user_id = $2 OR ad.business_id = $3)';
      accessParams.push(req.user.id);
      accessParams.push(req.user.business_id);
      logger.debug(`🔍 Client access check: trial_user_id=${req.user.id}, business_id=${req.user.business_id}`);
    }

    const accessResult = await query(accessCheckQuery, accessParams);
    logger.debug(`🔍 Access check result: found ${accessResult.rows.length} agents`, accessResult.rows.length > 0 ? accessResult.rows[0] : 'none');

    if (accessResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Agent not found or access denied',
        code: 'AGENT_NOT_FOUND'
      });
    }

    const agent = accessResult.rows[0];

    // Remove the agent (soft delete - set is_active = false AND soft_delete = true)
    await query(
      `UPDATE agent_devices
       SET is_active = false,
           soft_delete = true,
           status = 'offline',
           updated_at = NOW()
       WHERE id = $1`,
      [agent_id]
    );

    logger.debug(`🗑️  Agent removed (soft deleted): ${agent.device_name} (${agent_id}) by user ${req.user.email}`);

    // Cleanup: also remove the matching node from MeshCentral so
    // the orphan device record doesn't linger as a connectable
    // node a technician could still reach. Best-effort — if
    // MeshCentral is down or the node was never enrolled (free
    // tier, never enabled remote control), the soft-delete still
    // succeeds and we just log.
    try {
      const result = await meshcentralService.removeDeviceByName(agent.device_name);
      if (result.removed > 0) {
        logger.debug(`🗑️  MeshCentral cleanup: removed ${result.removed} node(s) named "${agent.device_name}"`);
      }
    } catch (mcErr) {
      logger.warn(`⚠ MeshCentral cleanup for "${agent.device_name}" failed (non-fatal):`, mcErr.message);
    }

    res.json({
      success: true,
      message: 'Agent removed successfully',
      data: {
        agent_id: agent_id,
        device_name: agent.device_name
      }
    });

  } catch (error) {
    logger.error('Deactivate agent error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to deactivate agent',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Get Agent Metrics History
 * GET /api/agents/:agent_id/metrics/history
 *
 * Returns time-series metrics data for charting
 */
router.get('/:agent_id/metrics/history', authMiddleware, createMetricsHistoryHandler({ query, logger }));

/**
 * Get Agent Alert History
 * GET /api/agents/:agent_id/alerts
 *
 * Returns alert history for a specific agent
 */
router.get('/:agent_id/alerts', authMiddleware, async (req, res) => {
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

    // Build query for alert history
    let queryText = `
      SELECT
        aah.id,
        aah.agent_alert_id,
        aah.triggered_at,
        aah.resolved_at,
        aah.severity,
        aah.alert_message,
        aah.metric_value,
        aah.threshold_value,
        aah.status,
        aa.alert_name,
        aa.alert_type
      FROM agent_alert_history aah
      LEFT JOIN agent_alerts aa ON aah.agent_alert_id = aa.id
      WHERE aah.agent_device_id = $1
    `;

    const params = [agent_id];
    let paramIndex = 2;

    // Filter by status if provided
    if (status) {
      queryText += ` AND aah.status = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    queryText += ' ORDER BY aah.triggered_at DESC LIMIT 100';

    const alertsResult = await query(queryText, params);

    res.json({
      success: true,
      data: {
        alerts: alertsResult.rows,
        count: alertsResult.rows.length
      }
    });

  } catch (error) {
    logger.error('Get agent alerts error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch agent alerts',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});


/**
 * Update Agent Settings (Employee Only - RBAC Controlled)
 * PATCH /api/agents/:agent_id
 *
 * Updates agent device name, service location, monitoring status, etc.
 */
router.patch('/:agent_id', authMiddleware, requireEmployee, async (req, res) => {
  try {
    const { agent_id } = req.params;
    const { device_name, device_type, service_location_id, monitoring_enabled, is_active } = req.body;

    // Verify agent exists
    const agentResult = await query(
      'SELECT id, business_id FROM agent_devices WHERE id = $1 AND soft_delete = false',
      [agent_id]
    );

    if (agentResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Agent not found',
        code: 'AGENT_NOT_FOUND'
      });
    }

    // A service location always belongs to exactly one business. Accepting a
    // location from another business leaves the dashboard showing the wrong
    // business's address on this device (seen when a device moved businesses
    // but kept its old service_location_id). Reject the mismatch instead.
    if (service_location_id !== undefined && service_location_id) {
      if (!isUuid(String(service_location_id))) {
        return res.status(400).json({
          success: false,
          message: 'Invalid service location id',
          code: 'INVALID_SERVICE_LOCATION'
        });
      }
      const locResult = await query(
        'SELECT business_id FROM service_locations WHERE id = $1',
        [service_location_id]
      );
      if (locResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Service location not found',
          code: 'LOCATION_NOT_FOUND'
        });
      }
      if (locResult.rows[0].business_id !== agentResult.rows[0].business_id) {
        return res.status(400).json({
          success: false,
          message: 'Service location belongs to a different business',
          code: 'LOCATION_BUSINESS_MISMATCH'
        });
      }
    }

    // Build dynamic update query based on provided fields
    const updates = [];
    const values = [];
    let paramIndex = 1;

    if (device_name !== undefined) {
      updates.push(`device_name = $${paramIndex}`);
      values.push(device_name);
      paramIndex++;
    }

    if (device_type !== undefined) {
      updates.push(`device_type = $${paramIndex}`);
      values.push(device_type);
      paramIndex++;
    }

    if (service_location_id !== undefined) {
      updates.push(`service_location_id = $${paramIndex}`);
      values.push(service_location_id || null);
      paramIndex++;
    }

    if (monitoring_enabled !== undefined) {
      updates.push(`monitoring_enabled = $${paramIndex}`);
      values.push(monitoring_enabled);
      paramIndex++;
    }

    if (is_active !== undefined) {
      updates.push(`is_active = $${paramIndex}`);
      values.push(is_active);
      paramIndex++;
    }

    // Always update the updated_at timestamp
    updates.push('updated_at = NOW()');

    if (updates.length === 1) {
      // Only updated_at, no actual changes
      return res.status(400).json({
        success: false,
        message: 'No valid fields provided for update',
        code: 'NO_UPDATES'
      });
    }

    // Add agent_id as last parameter
    values.push(agent_id);

    // Execute update
    await query(
      `UPDATE agent_devices SET ${updates.join(', ')} WHERE id = $${paramIndex}`,
      values
    );

    logger.debug(`✅ Agent ${agent_id} updated successfully by ${req.user.id}`);

    res.json({
      success: true,
      message: 'Agent updated successfully'
    });

  } catch (error) {
    logger.error('Update agent error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update agent',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * Regenerate Agent Token (Employee Only - RBAC Controlled)
 * POST /api/agents/:agent_id/regenerate-token
 *
 * Generates a new JWT token for the agent and invalidates the old one
 * Restricted to executive, admin, and manager roles only
 */
router.post('/:agent_id/regenerate-token', authMiddleware, requireEmployee, async (req, res) => {
  try {
    const { agent_id } = req.params;
    const userRole = req.user.role;

    // RBAC check - only executive, admin, and manager can regenerate tokens
    const allowedRoles = ['executive', 'admin', 'manager'];
    if (!allowedRoles.includes(userRole)) {
      return res.status(403).json({
        success: false,
        message: 'Insufficient permissions. Only executives, admins, and managers can regenerate tokens.',
        code: 'INSUFFICIENT_PERMISSIONS'
      });
    }

    // Verify agent exists and get business info
    const agentResult = await query(
      `SELECT id, business_id, service_location_id, device_name FROM agent_devices
       WHERE id = $1 AND soft_delete = false`,
      [agent_id]
    );

    if (agentResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Agent not found',
        code: 'AGENT_NOT_FOUND'
      });
    }

    const agent = agentResult.rows[0];

    // Generate new opaque agent token (see authenticateAgent
    // middleware for rationale). Used to rotate a single agent's
    // token without affecting any others.
    const newToken = crypto.randomBytes(48).toString('base64url');

    // Update agent with new token
    await query(
      `UPDATE agent_devices
       SET agent_token = $1, updated_at = NOW()
       WHERE id = $2`,
      [newToken, agent_id]
    );

    logger.debug(`🔑 Token regenerated for agent ${agent.device_name} (${agent_id}) by ${req.user.first_name} ${req.user.last_name} (${userRole})`);

    res.json({
      success: true,
      message: 'Token regenerated successfully',
      data: {
        token: newToken
      }
    });

  } catch (error) {
    logger.error('Regenerate token error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to regenerate token',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

export default router;
