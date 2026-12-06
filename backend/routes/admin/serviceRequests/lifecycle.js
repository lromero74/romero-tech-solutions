import express from 'express';
import { logger } from '../../../utils/logger.js';
import { getPool } from '../../../config/database.js';
import { websocketService } from '../../../services/websocketService.js';
import { generateRequestNumber } from '../../../utils/requestNumberGenerator.js';
import { requirePermission } from '../../../middleware/permissionMiddleware.js';
import {
  handleServiceRequestAcknowledged,
  handleServiceRequestStarted
} from '../../../services/workflowService.js';
import { notifyClientOfEvent } from '../../../services/clientStatusNotifications.js';
import {
  computeRequestPricing,
  computeCostEstimate
} from '../../../services/engagementPricing.js';
import {
  claimReferralReward,
  attachRewardToInvoice,
  releaseReferralReward
} from '../../../services/referralService.js';
// NOTE: pushRoutes is imported lazily inside the reschedule handler (not at
// module top) because it configures web-push at load and crashes without
// VAPID keys — same pattern as utils/mfaUtils.js.

const router = express.Router();

// Advance the workflow row + send the workflow emails after an in-app action.
// The service_requests UPDATE already succeeded, so a failure here is logged, never surfaced
// (the scheduler guard reconciles the workflow row anyway).
export async function advanceWorkflow(handler, serviceRequestId, employeeId, label) {
  try {
    await handler(serviceRequestId, employeeId);
  } catch (error) {
    logger.error(`Workflow ${label} notification failed for ${serviceRequestId} (request update kept):`, error);
  }
}

/**
 * GET /api/admin/service-requests/:id
 * Get single service request with full details
 */
router.get('/service-requests/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPool();

    const query = `
      SELECT
        sr.*,
        sr.assigned_to_employee_id as assigned_technician_id,
        srs.name as status,
        srs.description as status_description,
        srs.color_code as status_color,
        ul.name as urgency_name,
        ul.color_code as urgency_color,
        ul.max_response_time_hours,
        pl.name as priority_name,
        pl.color_code as priority_color,
        pl.escalation_hours,
        st.name as service_type_name,
        b.business_name,
        sl.address_label as location_name,
        sl.street,
        sl.city,
        sl.state,
        sl.zip_code,
        sl.contact_person as location_contact_person,
        sl.contact_phone as location_contact_phone,
        client.first_name as client_first_name,
        client.last_name as client_last_name,
        client.email as client_email,
        client.phone as client_phone,
        tech.first_name as technician_first_name,
        tech.last_name as technician_last_name,
        tech.email as technician_email,
        tech.phone as technician_phone,
        ack.first_name as acknowledged_by_first_name,
        ack.last_name as acknowledged_by_last_name,
        closed.first_name as closed_by_first_name,
        closed.last_name as closed_by_last_name,
        cr.reason_name as closure_reason,
        cr.reason_description as closure_reason_description
      FROM service_requests sr
      LEFT JOIN service_request_statuses srs ON sr.status_id = srs.id
      LEFT JOIN urgency_levels ul ON sr.urgency_level_id = ul.id
      LEFT JOIN priority_levels pl ON sr.priority_level_id = pl.id
      LEFT JOIN service_types st ON sr.service_type_id = st.id
      LEFT JOIN businesses b ON sr.business_id = b.id
      LEFT JOIN service_locations sl ON sr.service_location_id = sl.id
      LEFT JOIN users client ON sr.client_id = client.id
      LEFT JOIN employees tech ON sr.assigned_to_employee_id = tech.id
      LEFT JOIN employees ack ON sr.acknowledged_by_employee_id = ack.id
      LEFT JOIN employees closed ON sr.closed_by_employee_id = closed.id
      LEFT JOIN service_request_closure_reasons cr ON sr.closure_reason_id = cr.id
      WHERE sr.id = $1 AND sr.soft_delete = false
    `;

    const result = await pool.query(query, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });

  } catch (error) {
    logger.error('Error fetching service request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch service request',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 5000;
const PAST_GRACE_MS = 5 * 60 * 1000;

const isBlank = v => v === undefined || v === null || v === '';

/**
 * Validate + normalise the admin create-service-request body. Pure.
 * Returns {error} or {value}. Every id must be a UUID and every free-text
 * field is length-capped; SQL still uses parameters only.
 */
export function validateCreateServiceRequestBody(body = {}) {
  const b = body || {};
  if (typeof b.title !== 'string' || b.title.trim().length < 1 || b.title.trim().length > MAX_TITLE) {
    return { error: `title is required (1-${MAX_TITLE} characters)` };
  }
  if (!isBlank(b.description) && (typeof b.description !== 'string' || b.description.length > MAX_DESCRIPTION)) {
    return { error: `description must be text of at most ${MAX_DESCRIPTION} characters` };
  }
  for (const k of ['business_id', 'client_id', 'service_location_id']) {
    if (typeof b[k] !== 'string' || !UUID_RE.test(b[k])) return { error: `${k} is required and must be a UUID` };
  }
  for (const k of ['urgency_level_id', 'priority_level_id', 'service_type_id']) {
    if (!isBlank(b[k]) && (typeof b[k] !== 'string' || !UUID_RE.test(b[k]))) return { error: `${k} must be a UUID` };
  }

  let requestedDuration = null;
  if (!isBlank(b.requested_duration_minutes)) {
    const n = typeof b.requested_duration_minutes === 'string' && /^\d+$/.test(b.requested_duration_minutes.trim())
      ? Number(b.requested_duration_minutes) : b.requested_duration_minutes;
    if (!Number.isInteger(n) || n < 1 || n > 1440) {
      return { error: 'requested_duration_minutes must be an integer between 1 and 1440' };
    }
    requestedDuration = n;
  }

  let requestedDatetime = null;
  if (!isBlank(b.requested_datetime)) {
    const d = typeof b.requested_datetime === 'string' ? new Date(b.requested_datetime) : new Date(NaN);
    if (Number.isNaN(d.getTime())) return { error: 'requested_datetime must be a valid ISO date-time' };
    if (d.getTime() < Date.now() - PAST_GRACE_MS) return { error: 'requested_datetime cannot be in the past' };
    requestedDatetime = b.requested_datetime;
  }

  const contact = (k, max) => {
    if (isBlank(b[k])) return { v: null };
    if (typeof b[k] !== 'string' || b[k].length > max) return { err: `${k} must be text of at most ${max} characters` };
    return { v: b[k].trim() || null };
  };
  const name = contact('primary_contact_name', 200);
  const phone = contact('primary_contact_phone', 40);
  const email = contact('primary_contact_email', 255);
  for (const c of [name, phone, email]) if (c.err) return { error: c.err };
  if (email.v && !EMAIL_RE.test(email.v)) return { error: 'primary_contact_email must be a valid email address' };

  return {
    value: {
      title: b.title.trim(),
      description: isBlank(b.description) ? '' : b.description,
      businessId: b.business_id,
      clientId: b.client_id,
      serviceLocationId: b.service_location_id,
      urgencyLevelId: isBlank(b.urgency_level_id) ? null : b.urgency_level_id,
      priorityLevelId: isBlank(b.priority_level_id) ? null : b.priority_level_id,
      serviceTypeId: isBlank(b.service_type_id) ? null : b.service_type_id,
      requestedDuration,
      requestedDatetime,
      primaryContactName: name.v,
      primaryContactPhone: phone.v,
      primaryContactEmail: email.v
    }
  };
}

/**
 * Tenant integrity: the client must be an active, non-deleted client user of
 * the SAME business, and the service location must belong to that business.
 * Returns {ok:true} or {status, message}.
 */
export async function verifyClientLocationTenancy(q, { businessId, clientId, serviceLocationId }) {
  const client = await q(
    `SELECT id FROM users
     WHERE id = $1 AND business_id = $2 AND role = 'client'
       AND is_active = true AND COALESCE(soft_delete, false) = false`,
    [clientId, businessId]
  );
  if (client.rows.length === 0) {
    return { status: 400, message: 'client_id is not an active client of the selected business' };
  }
  const location = await q(
    `SELECT id FROM service_locations
     WHERE id = $1 AND business_id = $2 AND COALESCE(soft_delete, false) = false`,
    [serviceLocationId, businessId]
  );
  if (location.rows.length === 0) {
    return { status: 400, message: 'service_location_id does not belong to the selected business' };
  }
  return { ok: true };
}

/**
 * urgency_level_id and priority_level_id are NOT NULL on service_requests. The employee form
 * does not ask for them, so default to Normal urgency / Medium priority (the client create
 * flow's defaults) unless the caller supplied ids. Returns {urgencyLevelId, priorityLevelId}
 * or {error}.
 */
export async function resolveCreateDefaults(q, { urgencyLevelId, priorityLevelId }) {
  const resolve = async (table, suppliedId, defaultName, label) => {
    if (suppliedId) {
      const r = await q(`SELECT id FROM ${table} WHERE id = $1 AND COALESCE(is_active, true) = true`, [suppliedId]);
      if (r.rows.length === 0) return { error: `Unknown ${label} level`, status: 400 };
      return { id: suppliedId };
    }
    const r = await q(`SELECT id FROM ${table} WHERE name = '${defaultName}' ORDER BY created_at ASC LIMIT 1`);
    if (r.rows.length === 0) return { error: `No default ${label} level found.`, status: 500 };
    return { id: r.rows[0].id };
  };
  const urgency = await resolve('urgency_levels', urgencyLevelId, 'Normal', 'urgency');
  if (urgency.error) return urgency;
  const priority = await resolve('priority_levels', priorityLevelId, 'Medium', 'priority');
  if (priority.error) return priority;
  return { urgencyLevelId: urgency.id, priorityLevelId: priority.id };
}

/**
 * POST /api/admin/service-requests
 * Create a service request as an employee on behalf of a client (admin
 * supplies business/client/location; numbering and Submitted default mirror
 * the client create flow). Pricing (first-engagement offer) is computed from
 * client_id at invoice time, so saving client_id is all it needs.
 */
router.post('/service-requests', requirePermission('add.service_requests.enable'), async (req, res) => {
  try {
    const parsed = validateCreateServiceRequestBody(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }
    const {
      title, description, businessId, clientId, serviceLocationId,
      urgencyLevelId, priorityLevelId, serviceTypeId, requestedDatetime,
      requestedDuration, primaryContactName, primaryContactPhone, primaryContactEmail
    } = parsed.value;

    const pool = await getPool();
    const q = (sql, params) => pool.query(sql, params);
    const tenancy = await verifyClientLocationTenancy(q, { businessId, clientId, serviceLocationId });
    if (!tenancy.ok) {
      return res.status(tenancy.status).json({ success: false, message: tenancy.message });
    }
    const requestNumber = await generateRequestNumber(pool);

    const statusResult = await pool.query(`
      SELECT id FROM service_request_statuses
      WHERE name = 'Submitted' AND is_active = true
      ORDER BY display_order ASC, created_at ASC LIMIT 1
    `);
    if (statusResult.rows.length === 0) {
      return res.status(500).json({ success: false, message: 'No default service request status found.' });
    }

    const levels = await resolveCreateDefaults(q, { urgencyLevelId, priorityLevelId });
    if (levels.error) {
      return res.status(levels.status || 500).json({ success: false, message: levels.error });
    }
    const { urgencyLevelId: finalUrgencyLevelId, priorityLevelId: finalPriorityLevelId } = levels;

    // created_by_user_id is NOT NULL REFERENCES users(id) and employees are not
    // users rows, so the on-behalf-of client is recorded as creator.
    const result = await pool.query(`
      INSERT INTO service_requests (
        request_number, title, description, client_id, business_id,
        service_location_id, created_by_user_id, requested_datetime,
        requested_duration_minutes, urgency_level_id, priority_level_id,
        status_id, primary_contact_name, primary_contact_phone,
        primary_contact_email, service_type_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      RETURNING id, request_number, created_at
    `, [
      requestNumber, title, description, clientId, businessId,
      serviceLocationId, clientId, requestedDatetime,
      requestedDuration, finalUrgencyLevelId, finalPriorityLevelId,
      statusResult.rows[0].id, primaryContactName,
      primaryContactPhone, primaryContactEmail,
      serviceTypeId
    ]);

    const ws = req.app.get('websocketService');
    if (ws) ws.broadcastServiceRequestUpdate(result.rows[0].id, 'created', { requestNumber });

    res.status(201).json({ success: true, data: result.rows[0], message: 'Service request created successfully' });

    // Tell the client we set this up for them (idempotent, never throws, never blocks the response).
    notifyClientOfEvent({ event: 'created_for_client', serviceRequestId: result.rows[0].id });
  } catch (error) {
    logger.error('Error creating service request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create service request',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * DELETE /api/admin/service-requests/:id
 * Soft-delete a service request (sets soft_delete, keeps history/notes
 * rows intact; list queries already filter soft_delete = false).
 */
router.delete('/service-requests/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPool();
    const deletedBy = req.employeeId || req.user?.id || null;
    const result = await pool.query(`
      UPDATE service_requests
      SET soft_delete = true, deleted_at = NOW(), deleted_by_user_id = $2
      WHERE id = $1 AND soft_delete = false
      RETURNING id
    `, [id, deletedBy]);
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Service request not found' });
    }

    const ws = req.app.get('websocketService');
    if (ws) ws.broadcastServiceRequestUpdate(id, 'deleted', {});

    res.json({ success: true, message: 'Service request deleted successfully' });
  } catch (error) {
    logger.error('Error deleting service request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete service request',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

/**
 * PUT /api/admin/service-requests/:id/assign
 * Assign service request to technician
 */
router.put('/service-requests/:id/assign', async (req, res) => {
  try {
    const { id } = req.params;
    const { technicianId, assumeOwnership } = req.body;
    const assignedByUserId = req.user?.id; // Get the current user performing the assignment
    const pool = await getPool();

    if (!technicianId) {
      return res.status(400).json({
        success: false,
        message: 'Technician ID is required'
      });
    }

    if (!assignedByUserId) {
      return res.status(401).json({
        success: false,
        message: 'User authentication required for assignment'
      });
    }

    // Get the previous assignment for logging
    const previousQuery = `
      SELECT assigned_to_employee_id,
             (SELECT CONCAT(first_name, ' ', last_name) FROM employees WHERE id = assigned_to_employee_id) as previous_tech_name
      FROM service_requests
      WHERE id = $1 AND soft_delete = false
    `;
    const previousResult = await pool.query(previousQuery, [id]);
    const previousTechnicianId = previousResult.rows[0]?.assigned_to_employee_id;

    // Update service request
    const updateQuery = `
      UPDATE service_requests
      SET
        assigned_to_employee_id = $1,
        updated_at = NOW()
      WHERE id = $2 AND soft_delete = false
      RETURNING id, request_number
    `;

    const result = await pool.query(updateQuery, [technicianId, id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    // Also create assignment record in service_request_assignments table
    // First, check if an assignment already exists
    const existingAssignment = await pool.query(
      `SELECT id FROM service_request_assignments
       WHERE service_request_id = $1 AND technician_id = $2 AND assignment_type = 'primary'`,
      [id, technicianId]
    );

    if (existingAssignment.rows.length > 0) {
      // Update existing assignment
      await pool.query(
        `UPDATE service_request_assignments
         SET is_active = true, assigned_at = NOW(), assigned_by_user_id = $3
         WHERE service_request_id = $1 AND technician_id = $2 AND assignment_type = 'primary'`,
        [id, technicianId, assignedByUserId]
      );
    } else {
      // Create new assignment
      await pool.query(
        `INSERT INTO service_request_assignments (
          service_request_id,
          technician_id,
          assigned_by_user_id,
          assignment_type,
          is_active,
          assigned_at
        ) VALUES ($1, $2, $3, 'primary', true, NOW())`,
        [id, technicianId, assignedByUserId]
      );
    }

    // If this is an ownership assumption, create an automatic note
    if (assumeOwnership) {
      const newTechQuery = await pool.query('SELECT CONCAT(first_name, \' \', last_name) as name FROM employees WHERE id = $1', [technicianId]);
      const newTechName = newTechQuery.rows[0]?.name || 'Unknown';
      const previousTechName = previousResult.rows[0]?.previous_tech_name;

      let noteText;
      if (previousTechnicianId) {
        noteText = `${newTechName} assumed ownership of this service request from ${previousTechName}`;
      } else {
        noteText = `${newTechName} assumed ownership of this unassigned service request`;
      }

      // Create a system note for the ownership assumption
      await pool.query(`
        INSERT INTO service_request_notes (
          service_request_id,
          note_text,
          note_type,
          created_by_type,
          created_by_id,
          created_by_name,
          is_visible_to_client,
          created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
      `, [
        id,                      // service_request_id
        noteText,                // note_text
        'system',                // note_type
        'employee',              // created_by_type
        technicianId,            // created_by_id
        newTechName,             // created_by_name
        false                    // is_visible_to_client (system notes are internal)
      ]);
    }

    // Broadcast service request update via WebSocket
    logger.debug('🔍 [ASSIGN] Attempting to broadcast WebSocket update...');
    const websocketService = req.app.get('websocketService');
    logger.debug('🔍 [ASSIGN] websocketService exists:', !!websocketService);
    if (websocketService) {
      logger.debug('🔍 [ASSIGN] Calling broadcastServiceRequestUpdate for SR:', id);
      websocketService.broadcastServiceRequestUpdate(id, 'updated', {
        action: 'assigned',
        assignedTechnicianId: technicianId
      });
      logger.debug('✅ [ASSIGN] Broadcast completed');
    } else {
      logger.warn('❌ [ASSIGN] websocketService not available on req.app!');
    }

    res.json({
      success: true,
      message: assumeOwnership ? 'Ownership assumed successfully' : 'Service request assigned successfully',
      data: result.rows[0]
    });

  } catch (error) {
    logger.error('Error assigning service request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to assign service request',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * PUT /api/admin/service-requests/:id/acknowledge
 * Acknowledge service request (technician acknowledges they've seen the assignment)
 */
router.put('/service-requests/:id/acknowledge', async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPool();

    // Get employee ID from req.user (set by auth middleware)
    const employeeId = req.user?.id || req.user?.employeeId;

    if (!employeeId) {
      return res.status(400).json({
        success: false,
        message: 'Employee ID not found in session'
      });
    }

    // Get "Acknowledged" status ID
    const statusQuery = await pool.query(`
      SELECT id FROM service_request_statuses
      WHERE name = 'Acknowledged' AND is_active = true
      LIMIT 1
    `);

    const acknowledgeStatusId = statusQuery.rows[0]?.id;

    const updateQuery = `
      UPDATE service_requests
      SET
        acknowledged_at = NOW(),
        acknowledged_by_employee_id = $1,
        assigned_to_employee_id = $1,
        status_id = $2,
        last_status_change = NOW(),
        updated_at = NOW()
      WHERE id = $3 AND soft_delete = false
      RETURNING id, request_number, acknowledged_at
    `;

    const result = await pool.query(updateQuery, [employeeId, acknowledgeStatusId, id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    // Get previous status name for the note
    const prevStatusQuery = await pool.query(`
      SELECT s.name as old_status
      FROM service_requests sr
      LEFT JOIN service_request_statuses s ON s.id = sr.status_id
      WHERE sr.id = $1
    `, [id]);
    const oldStatus = prevStatusQuery.rows[0]?.old_status || 'Submitted';

    // Add a note documenting the status change with timestamps
    const employeeName = `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email;
    const acknowledgedAt = result.rows[0].acknowledged_at;
    const localTime = new Date(acknowledgedAt).toLocaleString('en-US');
    const utcTime = new Date(acknowledgedAt).toISOString().replace('T', ' ').substring(0, 19) + ' UTC';

    const noteText = `Status changed from "${oldStatus}" to "Acknowledged" by ${employeeName}\nLocal Time: ${localTime}\nUTC: ${utcTime}`;

    const noteResult = await pool.query(`
      INSERT INTO service_request_notes (
        service_request_id,
        note_text,
        note_type,
        created_by_type,
        created_by_id,
        created_by_name,
        is_visible_to_client
      ) VALUES ($1, $2, 'status_change', 'employee', $3, $4, true)
      RETURNING id, note_text, note_type, created_by_type, created_by_name, created_at, is_visible_to_client
    `, [
      id,
      noteText,
      employeeId,
      employeeName
    ]);

    const newNote = noteResult.rows[0];

    // Broadcast service request update via WebSocket with note data
    logger.debug('🔍 [ADMIN-ACKNOWLEDGE] Attempting to broadcast WebSocket update...');
    const websocketService = req.app.get('websocketService');
    logger.debug('🔍 [ADMIN-ACKNOWLEDGE] websocketService exists:', !!websocketService);
    if (websocketService) {
      logger.debug('🔍 [ADMIN-ACKNOWLEDGE] Calling broadcastServiceRequestUpdate for SR:', id);
      websocketService.broadcastServiceRequestUpdate(id, 'updated', {
        status: 'acknowledged',
        assignedTechnician: employeeId,
        noteAdded: true,
        note: {
          id: newNote.id,
          note_text: newNote.note_text,
          note_type: newNote.note_type,
          created_by_type: newNote.created_by_type,
          created_by_name: newNote.created_by_name,
          created_at: newNote.created_at,
          is_visible_to_client: newNote.is_visible_to_client
        }
      });
      logger.debug('✅ [ADMIN-ACKNOWLEDGE] Broadcast completed');
    } else {
      logger.warn('❌ [ADMIN-ACKNOWLEDGE] websocketService not available on req.app!');
    }

    await advanceWorkflow(handleServiceRequestAcknowledged, id, employeeId, 'acknowledge');

    res.json({
      success: true,
      message: 'Service request acknowledged successfully',
      data: result.rows[0]
    });

  } catch (error) {
    logger.error('Error acknowledging service request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to acknowledge service request',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * PUT /api/admin/service-requests/:id/time-entry
 * Start or stop a time tracking entry for a service request
 */
router.put('/service-requests/:id/time-entry', async (req, res) => {
  logger.debug('🎯 TIME ENTRY ROUTE HIT:', { id: req.params.id, action: req.body.action, userId: req.user?.id });
  try {
    const { id } = req.params;
    const { action } = req.body; // 'start' or 'stop'
    const pool = await getPool();

    // Get employee ID from req.user
    const employeeId = req.user?.id || req.user?.employeeId;

    if (!employeeId) {
      return res.status(400).json({
        success: false,
        message: 'Employee ID not found in session'
      });
    }

    if (action === 'start') {
      // Check if there's already an active time entry for this employee and request
      const checkQuery = `
        SELECT id FROM service_request_time_entries
        WHERE service_request_id = $1
          AND technician_id = $2
          AND end_time IS NULL
      `;
      const checkResult = await pool.query(checkQuery, [id, employeeId]);

      if (checkResult.rows.length > 0) {
        return res.status(400).json({
          success: false,
          message: 'Time entry already started. Please stop the current entry first.'
        });
      }

      // Start new time entry
      const insertQuery = `
        INSERT INTO service_request_time_entries (
          service_request_id,
          technician_id,
          start_time,
          work_description
        ) VALUES ($1, $2, NOW(), $3)
        RETURNING id, start_time
      `;
      const result = await pool.query(insertQuery, [
        id,
        employeeId,
        'Time tracking in progress'
      ]);

      // Get current status to determine if this is "start" or "resume"
      const currentStatusQuery = await pool.query(`
        SELECT s.name
        FROM service_requests sr
        JOIN service_request_statuses s ON sr.status_id = s.id
        WHERE sr.id = $1
      `, [id]);
      const currentStatus = currentStatusQuery.rows[0]?.name;
      const isResuming = currentStatus === 'Paused';

      // Get "Started" status ID
      const statusQuery = await pool.query(`
        SELECT id FROM service_request_statuses
        WHERE name = 'Started' AND is_active = true
        LIMIT 1
      `);
      const startedStatusId = statusQuery.rows[0]?.id;

      // Update service request: set status to "Started", update timestamps
      await pool.query(`
        UPDATE service_requests
        SET
          status_id = $1,
          started_at = COALESCE(started_at, NOW()),
          last_status_change = NOW(),
          updated_at = NOW()
        WHERE id = $2
      `, [startedStatusId, id]);

      // Add a note documenting the state change with timestamps
      const employeeName = `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email;
      const now = new Date();
      const localTime = now.toLocaleString('en-US');
      const utcTime = now.toISOString().replace('T', ' ').substring(0, 19) + ' UTC';

      const noteText = isResuming
        ? `Status changed from "Paused" to "Started" by ${employeeName}\nLocal Time: ${localTime}\nUTC: ${utcTime}`
        : `Status changed from "${currentStatus}" to "Started" by ${employeeName}\nLocal Time: ${localTime}\nUTC: ${utcTime}`;

      const noteResult = await pool.query(`
        INSERT INTO service_request_notes (
          service_request_id,
          note_text,
          note_type,
          created_by_type,
          created_by_id,
          created_by_name,
          is_visible_to_client
        ) VALUES ($1, $2, 'status_change', 'employee', $3, $4, true)
        RETURNING id, note_text, note_type, created_by_type, created_by_name, created_at, is_visible_to_client
      `, [
        id,
        noteText,
        employeeId,
        employeeName
      ]);

      const newNote = noteResult.rows[0];

      // Broadcast service request update via WebSocket with note data
      logger.debug('🔍 [TIME-ENTRY-START] Attempting to broadcast WebSocket update...');
      const websocketService = req.app.get('websocketService');
      logger.debug('🔍 [TIME-ENTRY-START] websocketService exists:', !!websocketService);
      if (websocketService) {
        logger.debug('🔍 [TIME-ENTRY-START] Calling broadcastServiceRequestUpdate for SR:', id);
        websocketService.broadcastServiceRequestUpdate(id, 'updated', {
          action: 'time_entry_started',
          statusId: startedStatusId,
          noteAdded: true,
          note: {
            id: newNote.id,
            note_text: newNote.note_text,
            note_type: newNote.note_type,
            created_by_type: newNote.created_by_type,
            created_by_name: newNote.created_by_name,
            created_at: newNote.created_at,
            is_visible_to_client: newNote.is_visible_to_client
          }
        });
        logger.debug('✅ [TIME-ENTRY-START] Broadcast completed');
      } else {
        logger.warn('❌ [TIME-ENTRY-START] websocketService not available on req.app!');
      }

      await advanceWorkflow(handleServiceRequestStarted, id, employeeId, 'start');

      res.json({
        success: true,
        message: 'Time tracking started',
        data: result.rows[0]
      });

    } else if (action === 'stop') {
      // Find the active time entry
      const findQuery = `
        SELECT id, start_time FROM service_request_time_entries
        WHERE service_request_id = $1
          AND technician_id = $2
          AND end_time IS NULL
        ORDER BY start_time DESC
        LIMIT 1
      `;
      const findResult = await pool.query(findQuery, [id, employeeId]);

      if (findResult.rows.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No active time entry found to stop'
        });
      }

      const timeEntryId = findResult.rows[0].id;

      // Stop the time entry and calculate duration
      const updateQuery = `
        UPDATE service_request_time_entries
        SET
          end_time = NOW(),
          duration_minutes = EXTRACT(EPOCH FROM (NOW() - start_time)) / 60
        WHERE id = $1
        RETURNING id, start_time, end_time, duration_minutes
      `;
      const result = await pool.query(updateQuery, [timeEntryId]);

      // Get "Paused" status ID
      const pausedStatusQuery = await pool.query(`
        SELECT id FROM service_request_statuses
        WHERE name = 'Paused' AND is_active = true
        LIMIT 1
      `);
      const pausedStatusId = pausedStatusQuery.rows[0]?.id;

      // Update service request: change status to "Paused", update total duration
      const sumQuery = `
        UPDATE service_requests
        SET
          status_id = $1,
          total_work_duration_minutes = (
            SELECT COALESCE(SUM(duration_minutes), 0)
            FROM service_request_time_entries
            WHERE service_request_id = $2
          ),
          last_status_change = NOW(),
          updated_at = NOW()
        WHERE id = $2
        RETURNING total_work_duration_minutes
      `;
      const sumResult = await pool.query(sumQuery, [pausedStatusId, id]);

      // Add a note documenting the pause action with timestamps
      const employeeName = `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || req.user.email;
      const durationHours = (result.rows[0].duration_minutes / 60).toFixed(2);
      const now = new Date();
      const localTime = now.toLocaleString('en-US');
      const utcTime = now.toISOString().replace('T', ' ').substring(0, 19) + ' UTC';

      const noteText = `Status changed from "Started" to "Paused" by ${employeeName} (Session: ${durationHours} hours)\nLocal Time: ${localTime}\nUTC: ${utcTime}`;

      const noteResult = await pool.query(`
        INSERT INTO service_request_notes (
          service_request_id,
          note_text,
          note_type,
          created_by_type,
          created_by_id,
          created_by_name,
          is_visible_to_client
        ) VALUES ($1, $2, 'status_change', 'employee', $3, $4, true)
        RETURNING id, note_text, note_type, created_by_type, created_by_name, created_at, is_visible_to_client
      `, [
        id,
        noteText,
        employeeId,
        employeeName
      ]);

      const newNote = noteResult.rows[0];

      // Broadcast service request update via WebSocket with note data
      logger.debug('🔍 [TIME-ENTRY-STOP] Attempting to broadcast WebSocket update...');
      const websocketServiceStop = req.app.get('websocketService');
      logger.debug('🔍 [TIME-ENTRY-STOP] websocketService exists:', !!websocketServiceStop);
      if (websocketServiceStop) {
        logger.debug('🔍 [TIME-ENTRY-STOP] Calling broadcastServiceRequestUpdate for SR:', id);
        websocketServiceStop.broadcastServiceRequestUpdate(id, 'updated', {
          action: 'time_entry_stopped',
          statusId: pausedStatusId,
          noteAdded: true,
          note: {
            id: newNote.id,
            note_text: newNote.note_text,
            note_type: newNote.note_type,
            created_by_type: newNote.created_by_type,
            created_by_name: newNote.created_by_name,
            created_at: newNote.created_at,
            is_visible_to_client: newNote.is_visible_to_client
          }
        });
        logger.debug('✅ [TIME-ENTRY-STOP] Broadcast completed');
      } else {
        logger.warn('❌ [TIME-ENTRY-STOP] websocketService not available on req.app!');
      }

      res.json({
        success: true,
        message: 'Time tracking stopped',
        data: {
          timeEntry: result.rows[0],
          totalDuration: sumResult.rows[0].total_work_duration_minutes
        }
      });

    } else {
      return res.status(400).json({
        success: false,
        message: 'Invalid action. Must be "start" or "stop"'
      });
    }

  } catch (error) {
    logger.error('Error managing time entry:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to manage time entry',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * PUT /api/admin/service-requests/:id/status
 * Update service request status
 */
router.put('/service-requests/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { statusId, notes } = req.body;
    const pool = await getPool();

    if (!statusId) {
      return res.status(400).json({
        success: false,
        message: 'Status ID is required'
      });
    }

    const updateQuery = `
      UPDATE service_requests
      SET
        status_id = $1,
        last_status_change = NOW(),
        updated_at = NOW()
      WHERE id = $2 AND soft_delete = false
      RETURNING id, request_number
    `;

    const result = await pool.query(updateQuery, [statusId, id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    // Log status change in history
    if (notes) {
      const historyQuery = `
        INSERT INTO service_request_history (
          service_request_id,
          changed_by_user_id,
          change_type,
          change_description,
          created_at
        ) VALUES ($1, $2, 'status_change', $3, NOW())
      `;

      // Note: req.user.id should be available from auth middleware
      await pool.query(historyQuery, [id, req.user?.id || null, notes]);
    }

    // Broadcast service request update via WebSocket
    logger.debug('🔍 [STATUS-UPDATE] Attempting to broadcast WebSocket update...');
    const websocketService = req.app.get('websocketService');
    logger.debug('🔍 [STATUS-UPDATE] websocketService exists:', !!websocketService);
    if (websocketService) {
      logger.debug('🔍 [STATUS-UPDATE] Calling broadcastServiceRequestUpdate for SR:', id);
      websocketService.broadcastServiceRequestUpdate(id, 'updated', {
        statusId: statusId
      });
      logger.debug('✅ [STATUS-UPDATE] Broadcast completed');
    } else {
      logger.warn('❌ [STATUS-UPDATE] websocketService not available on req.app!');
    }

    res.json({
      success: true,
      message: 'Service request status updated successfully',
      data: result.rows[0]
    });

  } catch (error) {
    logger.error('Error updating service request status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update service request status',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

export const CLOSE_NEEDS_TIME_MESSAGE = 'Record time (Start/Stop or add a manual time entry) before completing';
const CLOSE_FROM_ACTIVE = new Set(['started', 'in progress', 'paused']);
const CLOSE_ALREADY_FINAL = new Set(['closed', 'cancelled', 'completed']);

// Guard for the close route. Active work (Started/In Progress/Paused) closes as before;
// any not-yet-started request (Acknowledged, Submitted, ...) may close only when at least
// one closed time entry exists (e.g. a manual entry after a forgotten Start/Stop).
// Final statuses are refused. Unknown request -> ok (the UPDATE yields the 404).
export async function checkCloseAllowed(query, id) {
  const cur = await query(
    `SELECT srs.name AS status
       FROM service_requests sr
       JOIN service_request_statuses srs ON srs.id = sr.status_id
      WHERE sr.id = $1 AND sr.soft_delete = false`,
    [id]
  );
  if (cur.rows.length === 0) return { ok: true };
  const status = String(cur.rows[0].status || '').toLowerCase();
  if (CLOSE_FROM_ACTIVE.has(status)) return { ok: true };
  if (CLOSE_ALREADY_FINAL.has(status)) {
    return { ok: false, code: 409, message: `Service request is already ${cur.rows[0].status}` };
  }
  const t = await query(
    `SELECT EXISTS (
       SELECT 1 FROM service_request_time_entries
        WHERE service_request_id = $1 AND end_time IS NOT NULL
     ) AS has_time`,
    [id]
  );
  if (!t.rows[0]?.has_time) return { ok: false, code: 400, message: CLOSE_NEEDS_TIME_MESSAGE };
  return { ok: true };
}

/**
 * PUT /api/admin/service-requests/:id/close
 * Close/complete a service request with closure reason and resolution summary
 */
export function makeCloseHandler(getPoolFn, deps = {}) {
  const notify = deps.notify || notifyClientOfEvent;
  const referral = {
    claim: deps.referral?.claimReferralReward || claimReferralReward,
    attach: deps.referral?.attachRewardToInvoice || attachRewardToInvoice,
    release: deps.referral?.releaseReferralReward || releaseReferralReward
  };
  return async (req, res) => {
  // A referral reward claimed for this close but not yet backed by an invoice row.
  // The outer catch releases it so a failed close never leaves a reward consumed without an invoice.
  let pendingRewardClaim = null;
  let poolForRelease = null;
  try {
    const { id } = req.params;
    const { closureReasonId, resolutionSummary, actualDurationMinutes, equipmentUsed } = req.body;
    const pool = await getPoolFn();
    poolForRelease = pool;

    // Get employee ID from req.user
    const employeeId = req.user?.id || req.user?.employeeId;

    if (!employeeId) {
      return res.status(400).json({
        success: false,
        message: 'Employee ID not found in session'
      });
    }

    if (!closureReasonId || !resolutionSummary) {
      return res.status(400).json({
        success: false,
        message: 'Closure reason and resolution summary are required'
      });
    }

    const closeCheck = await checkCloseAllowed((sql, params) => pool.query(sql, params), id);
    if (!closeCheck.ok) {
      return res.status(closeCheck.code).json({ success: false, message: closeCheck.message });
    }

    // Get the "Closed" status ID
    const statusQuery = `
      SELECT id FROM service_request_statuses
      WHERE LOWER(name) = 'closed'
      LIMIT 1
    `;
    const statusResult = await pool.query(statusQuery);

    if (statusResult.rows.length === 0) {
      return res.status(500).json({
        success: false,
        message: 'Closed status not found in database'
      });
    }

    const completedStatusId = statusResult.rows[0].id;

    // Update service request
    // Note: Using equipment_needed field to store actual equipment used (equipment_used column doesn't exist in schema)
    const updateQuery = `
      UPDATE service_requests
      SET
        status_id = $1,
        closed_at = NOW(),
        closed_by_employee_id = $2,
        closure_reason_id = $3,
        resolution_summary = $4,
        actual_duration_minutes = $5,
        equipment_needed = $6,
        completed_date = NOW(),
        last_status_change = NOW(),
        updated_at = NOW()
      WHERE id = $7 AND soft_delete = false
      RETURNING id, request_number, closed_at
    `;
    const result = await pool.query(updateQuery, [
      completedStatusId,
      employeeId,
      closureReasonId,
      resolutionSummary,
      actualDurationMinutes || null,
      equipmentUsed || null, // This will be stored in equipment_needed field
      id
    ]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    const closedAt = result.rows[0].closed_at;

    // Close any open time entries (set end_time to the closure time)
    const closeTimeEntriesQuery = `
      UPDATE service_request_time_entries
      SET end_time = $1, updated_at = NOW()
      WHERE service_request_id = $2 AND end_time IS NULL
    `;
    const closeTimeEntriesResult = await pool.query(closeTimeEntriesQuery, [closedAt, id]);

    if (closeTimeEntriesResult.rowCount > 0) {
      logger.debug(`⏱️ Closed ${closeTimeEntriesResult.rowCount} open time entries for service request ${id}`);
    }

    // Log closure in history
    const historyQuery = `
      INSERT INTO service_request_history (
        service_request_id,
        changed_by_employee_id,
        action_type,
        notes,
        created_at
      ) VALUES ($1, $2, 'closure', $3, NOW())
    `;

    await pool.query(historyQuery, [
      id,
      employeeId,
      `Request closed with reason ID ${closureReasonId}. Resolution: ${resolutionSummary.substring(0, 100)}...`
    ]);

    // Check if closure reason is "Complete" - only generate invoice for completed requests
    const closureReasonQuery = await pool.query(`
      SELECT reason_name
      FROM service_request_closure_reasons
      WHERE id = $1
    `, [closureReasonId]);

    const closureReasonName = closureReasonQuery.rows[0]?.reason_name || '';
    const isCompleted = closureReasonName.toLowerCase() === 'complete';

    let createdInvoice = null;

    // One lookup for every websocket use below (a second local `const websocketService`
    // later in this scope shadowed the module import and threw a TDZ ReferenceError
    // after the invoice INSERT). A missing websocket must never fail the close.
    const ws = req.app?.get('websocketService');

    // Only generate invoice if the request was completed successfully
    if (isCompleted) {
    // Generate invoice
    // Get service request details with business info and rate
    const srDetailsQuery = `
      SELECT
        sr.id,
        sr.request_number,
        sr.title,
        sr.business_id,
        sr.created_at as service_start_date,
        sr.closed_at,
        sr.requested_datetime,
        sr.requested_duration_minutes,
        b.business_name,
        b.rate_category_id,
        hrc.base_hourly_rate,
        hrc.category_name as rate_category_name
      FROM service_requests sr
      JOIN businesses b ON sr.business_id = b.id
      LEFT JOIN hourly_rate_categories hrc ON b.rate_category_id = hrc.id
      WHERE sr.id = $1
    `;
    const srDetails = await pool.query(srDetailsQuery, [id]);

    if (srDetails.rows.length === 0) {
      throw new Error('Failed to fetch service request details for invoice');
    }

    const serviceRequest = srDetails.rows[0];

    // Get company settings
    const settingsQuery = `SELECT setting_key, setting_value FROM company_settings`;
    const settingsResult = await pool.query(settingsQuery);
    const settings = {};
    settingsResult.rows.forEach(row => {
      settings[row.setting_key] = row.setting_value;
    });

    const dueDays = parseInt(settings.invoice_due_days) || 30;
    const taxRate = parseFloat(settings.invoice_tax_rate) || 0;

    // Price the actual time entries with the single authoritative engine
    // (services/engagementPricing.js): Pacific tier classification, min 1 hour,
    // 15-minute rounding, first-engagement offer. Throws if no default rate
    // category exists (never silently prices at a hard-coded rate).
    const q = (sql, params) => pool.query(sql, params);
    let pricing = await computeRequestPricing(q, id, { taxRate, deps: deps.pricingDeps });
    if (!pricing) {
      throw new Error('Service request not found for invoice pricing');
    }
    // Referral reward: CLAIM (atomic) -> INSERT invoice -> ATTACH; any failure before the
    // invoice exists RELEASES the claim (see catch). Lost race => price without the discount.
    if (pricing.override?.source === 'referral') {
      const claimedId = pricing.override.rewardId;
      if (await referral.claim(q, claimedId, { serviceRequestId: id })) {
        pendingRewardClaim = claimedId;
      } else {
        pricing = await computeRequestPricing(q, id, { taxRate, deps: { ...deps.pricingDeps, skipReferral: true } });
        if (!pricing) {
          throw new Error('Service request not found for invoice pricing');
        }
      }
    }
    const { rate, isFirst: isFirstServiceRequest, offer, tiers, entries, result: priced } = pricing;
    const baseRate = rate.baseRate;

    const billedHours = (tierName) =>
      priced.billedTiers.filter(t => t.tierName === tierName).reduce((sum, t) => sum + t.hours, 0);
    const billedCost = (tierName) =>
      priced.billedTiers.filter(t => t.tierName === tierName).reduce((sum, t) => sum + t.cost, 0);
    const standardBillableHours = billedHours('Standard');
    const premiumBillableHours = billedHours('Premium');
    const emergencyBillableHours = billedHours('Emergency');
    // Effective Standard-line rate: a flat later-hour override/offer rate, else base x 1.0
    const standardRate = priced.billedTiers.find(t => t.tierName === 'Standard')?.rate ?? baseRate * 1.0;
    const premiumRate = baseRate * 1.5;
    const emergencyRate = baseRate * 2.0;
    const standardCost = billedCost('Standard');
    const premiumCost = billedCost('Premium');
    const emergencyCost = billedCost('Emergency');

    // subtotal includes the flat first-hour price when the offer applied
    const subtotal = priced.total;
    const taxAmount = priced.taxAmount;
    const totalAmount = priced.totalWithTax;

    // Generate unique invoice number (format: INV-YYYYMMDD-XXXX)
    const invoiceDate = new Date();
    const dateStr = invoiceDate.toISOString().slice(0, 10).replace(/-/g, '');
    const countQuery = `SELECT COUNT(*) as count FROM invoices WHERE invoice_number LIKE $1`;
    const countResult = await pool.query(countQuery, [`INV-${dateStr}-%`]);
    const invoiceCount = parseInt(countResult.rows[0].count) + 1;
    const invoiceNumber = `INV-${dateStr}-${invoiceCount.toString().padStart(4, '0')}`;

    // Calculate due date
    const dueDate = new Date(invoiceDate);
    dueDate.setDate(dueDate.getDate() + dueDays);

    // Calculate original cost estimate (snapshot at invoice time) from the
    // requested slot, using the same engine as the invoice itself.
    let originalCostEstimate = null;
    if (serviceRequest.requested_datetime && serviceRequest.requested_duration_minutes) {
      originalCostEstimate = computeCostEstimate({
        startUtc: new Date(serviceRequest.requested_datetime),
        durationMinutes: serviceRequest.requested_duration_minutes,
        tiers,
        baseRate,
        categoryName: rate.categoryName || 'Standard',
        isFirstEngagement: isFirstServiceRequest,
        offer
      });
    }

    // Build actual hours breakdown from time entries
    const tierActual = (name) => priced.actualTierMinutes[name] || 0;
    const actualHoursBreakdown = {
      timeEntries: entries.map(entry => ({
        startTime: entry.start,
        endTime: entry.end,
        isManual: entry.isManual === true
      })),
      standard: {
        actualMinutes: tierActual('Standard'),
        actualHours: (tierActual('Standard') / 60).toFixed(2),
        roundedHours: standardBillableHours.toFixed(2)
      },
      premium: {
        actualMinutes: tierActual('Premium'),
        actualHours: (tierActual('Premium') / 60).toFixed(2),
        roundedHours: premiumBillableHours.toFixed(2)
      },
      emergency: {
        actualMinutes: tierActual('Emergency'),
        actualHours: (tierActual('Emergency') / 60).toFixed(2),
        roundedHours: emergencyBillableHours.toFixed(2)
      },
      // New: billing quantity and first-engagement offer detail
      actualMinutes: priced.actualMinutes,
      billableMinutes: priced.billableMinutes,
      firstHourCharge: priced.firstHourCharge,
      firstEngagement: priced.firstEngagement,
      // Self-describing override snapshot (reason is internal; client APIs must not expose it)
      override: pricing.override
        ? { applied: true, source: pricing.override.source ?? 'staff', rewardId: pricing.override.rewardId ?? null, firstHourPrice: pricing.override.firstHourPrice, laterHourRate: pricing.override.laterHourRate, reason: pricing.override.reason ?? null, setByName: pricing.override.setByName ?? null, setAt: pricing.override.setAt ?? null }
        : { applied: false, firstHourPrice: null, laterHourRate: null, reason: null }
    };

    // Insert invoice with snapshots
    const invoiceQuery = `
      INSERT INTO invoices (
        service_request_id,
        business_id,
        invoice_number,
        base_hourly_rate,
        standard_hours,
        standard_rate,
        standard_cost,
        premium_hours,
        premium_rate,
        premium_cost,
        emergency_hours,
        emergency_rate,
        emergency_cost,
        waived_hours,
        is_first_service_request,
        subtotal,
        tax_rate,
        tax_amount,
        total_amount,
        issue_date,
        due_date,
        payment_status,
        work_description,
        rate_tiers_snapshot,
        original_cost_estimate,
        actual_hours_breakdown
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
        $16, $17, $18, $19, $20, $21, 'due', $22, $23, $24, $25
      )
      RETURNING id, invoice_number
    `;

    const invoiceResult = await pool.query(invoiceQuery, [
      id,
      serviceRequest.business_id,
      invoiceNumber,
      baseRate,
      standardBillableHours,
      standardRate,
      standardCost,
      premiumBillableHours,
      premiumRate,
      premiumCost,
      emergencyBillableHours,
      emergencyRate,
      emergencyCost,
      priced.waivedMinutes / 60,
      isFirstServiceRequest,
      subtotal,
      taxRate,
      taxAmount,
      totalAmount,
      invoiceDate,
      dueDate,
      resolutionSummary,
      JSON.stringify(tiers),                    // rate_tiers_snapshot
      JSON.stringify(originalCostEstimate),     // original_cost_estimate
      JSON.stringify(actualHoursBreakdown)      // actual_hours_breakdown
    ]);

    // Assign the outer binding (a block-scoped const here hid the invoice from the response/broadcast)
    createdInvoice = invoiceResult.rows[0];

    // The invoice row exists: the claim now stays consumed; link it (best effort, audited by the service).
    if (pendingRewardClaim) {
      const rewardId = pendingRewardClaim;
      pendingRewardClaim = null;
      try {
        await referral.attach(q, rewardId, createdInvoice.id);
      } catch (attachErr) {
        logger.error(`Referral reward ${rewardId} consumed but attaching invoice ${createdInvoice.id} failed:`, attachErr);
      }
    }

    // Get client ID to notify about new invoice
    const clientQuery = await pool.query(`
      SELECT u.id as client_id
      FROM businesses b
      JOIN users u ON b.id = u.business_id
      WHERE b.id = $1
      LIMIT 1
    `, [serviceRequest.business_id]);

    if (clientQuery.rows.length > 0) {
      const { client_id } = clientQuery.rows[0];

      // Notify the client about the new invoice
      if (ws) ws.notifyClientOfInvoiceUpdate(client_id, {
        invoiceId: createdInvoice.id,
        invoiceNumber: createdInvoice.invoice_number,
        totalAmount: totalAmount,
        paymentStatus: 'due',
        type: 'new_invoice'
      });
    }

    // Also notify admins
    if (ws) ws.broadcastInvoiceUpdateToAdmins({
      invoiceId: createdInvoice.id,
      invoiceNumber: createdInvoice.invoice_number,
      totalAmount: totalAmount,
      type: 'new_invoice'
    });
    } // End of invoice generation (only for completed requests)

    // Broadcast service request status change to all admins/employees
    logger.debug('🔍 [CLOSE] Attempting to broadcast WebSocket update...');
    logger.debug('🔍 [CLOSE] websocketService exists:', !!ws);
    if (ws) {
      logger.debug('🔍 [CLOSE] Calling broadcastServiceRequestUpdate for SR:', id);
      ws.broadcastServiceRequestUpdate(id, 'updated', {
        action: 'closed',
        statusChanged: true,
        newStatus: 'Closed',
        closed: true,
        invoiceGenerated: createdInvoice !== null,
        invoiceId: createdInvoice?.id,
        statusId: completedStatusId,
        closureReason: closureReasonName
      });
      logger.debug('✅ [CLOSE] Broadcast completed');
    } else {
      logger.warn('❌ [CLOSE] websocketService not available on req.app!');
    }

    // Tell the client it is closed (idempotent with the emailed-token path; never throws).
    notify({ event: 'closed', serviceRequestId: id, actorEmployeeId: employeeId, closeReasonId: closureReasonId });

    res.json({
      success: true,
      message: createdInvoice
        ? 'Service request closed successfully and invoice generated'
        : `Service request closed successfully (${closureReasonName})`,
      data: {
        ...result.rows[0],
        invoice: createdInvoice ? {
          id: createdInvoice.id,
          invoiceNumber: createdInvoice.invoice_number
        } : null
      }
    });

  } catch (error) {
    if (pendingRewardClaim) {
      try {
        await referral.release((sql, params) => poolForRelease.query(sql, params), pendingRewardClaim);
      } catch (releaseErr) {
        logger.error(`Failed to release referral reward ${pendingRewardClaim} after close error:`, releaseErr);
      }
    }
    logger.error('Error closing service request:', error);
    logger.error('Error stack:', error.stack);
    res.status(500).json({
      success: false,
      message: 'Failed to close service request',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error',
      details: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
  };
}

router.put('/service-requests/:id/close', makeCloseHandler(getPool));

/**
 * POST /api/admin/service-requests/:id/uncancel
 * Restore a cancelled service request (only if it hasn't started yet)
 */
router.post('/service-requests/:id/uncancel', async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const pool = await getPool();

    logger.debug(`📋 Admin uncancelling service request ${id}...`);

    // Get service request details
    const serviceRequestQuery = `
      SELECT
        sr.id,
        sr.request_number,
        sr.title,
        sr.requested_datetime,
        srs.name as status_name,
        srs.is_final_status
      FROM service_requests sr
      LEFT JOIN service_request_statuses srs ON sr.status_id = srs.id
      WHERE sr.id = $1 AND sr.soft_delete = false
    `;

    const serviceRequestResult = await pool.query(serviceRequestQuery, [id]);

    if (serviceRequestResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    const serviceRequest = serviceRequestResult.rows[0];

    // Check if request is cancelled
    if (serviceRequest.status_name.toLowerCase() !== 'cancelled') {
      return res.status(400).json({
        success: false,
        message: `Cannot uncancel service request with status: ${serviceRequest.status_name}`
      });
    }

    // Check if service request has already started or passed
    const now = new Date();
    const requestedDateTime = new Date(serviceRequest.requested_datetime);

    if (requestedDateTime < now) {
      return res.status(400).json({
        success: false,
        message: 'Cannot uncancel service request that has already started or passed'
      });
    }

    // Get "Submitted" status ID
    const submittedStatusQuery = `
      SELECT id FROM service_request_statuses
      WHERE name = 'Submitted' AND is_active = true
      LIMIT 1
    `;
    const submittedStatusResult = await pool.query(submittedStatusQuery);

    if (submittedStatusResult.rows.length === 0) {
      return res.status(500).json({
        success: false,
        message: 'Submitted status not found in system. Please contact administrator.'
      });
    }

    const submittedStatusId = submittedStatusResult.rows[0].id;

    // Update service request status to Submitted
    const updateQuery = `
      UPDATE service_requests
      SET
        status_id = $1,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING updated_at
    `;

    await pool.query(updateQuery, [submittedStatusId, id]);

    // Add uncancellation note
    const noteText = reason && reason.trim()
      ? `Service request restored by admin. Reason: ${reason.trim()}`
      : 'Service request restored by admin.';

    const insertNoteQuery = `
      INSERT INTO service_request_notes (
        service_request_id,
        note_text,
        note_type,
        created_by_type,
        created_by_id,
        created_by_name,
        is_visible_to_client
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    `;

    const employeeId = req.user?.id || null;
    const employeeName = req.user?.name || req.user?.email || 'Admin';

    await pool.query(insertNoteQuery, [
      id,
      noteText,
      'status_change',
      'employee',
      employeeId,
      employeeName,
      true
    ]);

    logger.debug(`✅ Service request ${serviceRequest.request_number} restored by ${employeeName}`);

    res.json({
      success: true,
      message: 'Service request restored successfully',
      data: {
        id: serviceRequest.id,
        requestNumber: serviceRequest.request_number,
        status: 'Submitted'
      }
    });

  } catch (error) {
    logger.error('❌ Error uncancelling service request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to uncancel service request',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

export const detailsRoutes = express.Router();

/**
 * PATCH /api/admin/service-requests/:id/details
 * Update title and/or description with change tracking
 */
detailsRoutes.patch('/service-requests/:id/details', async (req, res) => {
  try {
    const pool = await getPool();
    const { id } = req.params;
    const { title, description, updatedBy } = req.body;

    // Validate input
    if (!title && !description) {
      return res.status(400).json({
        success: false,
        message: 'At least one field (title or description) must be provided'
      });
    }

    if (!updatedBy || !updatedBy.id || !updatedBy.name || !updatedBy.type) {
      return res.status(400).json({
        success: false,
        message: 'updatedBy information is required (id, name, type)'
      });
    }

    // Get current service request details
    const currentResult = await pool.query(
      'SELECT title, description FROM service_requests WHERE id = $1',
      [id]
    );

    if (currentResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    const current = currentResult.rows[0];
    const updates = [];
    const params = [];
    let paramIndex = 1;
    const changes = [];

    // Helper function to generate unified diff
    const generateDiff = (oldText, newText, fieldName) => {
      const oldLines = (oldText || '').split('\n');
      const newLines = (newText || '').split('\n');

      let diff = `--- ${fieldName} (before)\n+++ ${fieldName} (after)\n`;

      const maxLines = Math.max(oldLines.length, newLines.length);
      for (let i = 0; i < maxLines; i++) {
        const oldLine = oldLines[i] || '';
        const newLine = newLines[i] || '';

        if (oldLine !== newLine) {
          if (oldLine) diff += `- ${oldLine}\n`;
          if (newLine) diff += `+ ${newLine}\n`;
        } else if (oldLine) {
          diff += `  ${oldLine}\n`;
        }
      }

      return diff;
    };

    // Track title changes
    if (title !== undefined && title !== current.title) {
      updates.push(`title = $${paramIndex}`);
      params.push(title);
      paramIndex++;

      const diff = generateDiff(current.title, title, 'Title');
      changes.push({
        field: 'title',
        oldValue: current.title,
        newValue: title,
        diff
      });
    }

    // Track description changes
    if (description !== undefined && description !== current.description) {
      updates.push(`description = $${paramIndex}`);
      params.push(description);
      paramIndex++;

      const diff = generateDiff(current.description, description, 'Description');
      changes.push({
        field: 'description',
        oldValue: current.description,
        newValue: description,
        diff
      });
    }

    // If no changes detected
    if (updates.length === 0) {
      return res.json({
        success: true,
        message: 'No changes detected',
        data: current
      });
    }

    // Update the service request
    updates.push(`updated_at = NOW()`);
    params.push(id);

    const updateQuery = `
      UPDATE service_requests
      SET ${updates.join(', ')}
      WHERE id = $${paramIndex}
      RETURNING *
    `;

    const updateResult = await pool.query(updateQuery, params);

    // Create note entries for each change
    for (const change of changes) {
      const noteText = `**${updatedBy.name}** updated the **${change.field}**:\n\n${change.diff}`;

      await pool.query(`
        INSERT INTO service_request_notes (
          service_request_id,
          note_text,
          note_type,
          created_by_type,
          created_by_id,
          created_by_name,
          is_visible_to_client
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [
        id,
        noteText,
        'field_change',
        updatedBy.type, // 'employee' or 'client'
        updatedBy.id,
        updatedBy.name,
        true // Visible to client
      ]);
    }

    res.json({
      success: true,
      message: `Successfully updated ${changes.map(c => c.field).join(' and ')}`,
      data: updateResult.rows[0],
      changes: changes.map(c => ({ field: c.field, diff: c.diff }))
    });

  } catch (error) {
    logger.error('Error updating service request details:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update service request details',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

export const rescheduleRoutes = express.Router();

/**
 * PATCH /api/admin/service-requests/:id/reschedule
 * Reschedule a service request (admin can reschedule any request)
 */
rescheduleRoutes.patch('/service-requests/:id/reschedule', async (req, res) => {
  try {
    const { id } = req.params;
    const { requestedDatetime, requestedDurationMinutes } = req.body;

    logger.debug('📅 [Admin] Reschedule request:', { id, requestedDatetime, requestedDurationMinutes });

    // Validate inputs
    if (!requestedDatetime || !requestedDurationMinutes) {
      return res.status(400).json({
        success: false,
        message: 'Missing required fields: requestedDatetime and requestedDurationMinutes'
      });
    }

    const pool = await getPool();

    // Verify the service request exists
    const checkQuery = `
      SELECT id, status_id, title, request_number, client_id
      FROM service_requests
      WHERE id = $1 AND soft_delete = false
    `;
    const checkResult = await pool.query(checkQuery, [id]);

    if (checkResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    const serviceRequest = checkResult.rows[0];

    // Check if request can be rescheduled (not closed or cancelled)
    const statusQuery = `
      SELECT name, is_final_status
      FROM service_request_statuses
      WHERE id = $1
    `;
    const statusResult = await pool.query(statusQuery, [serviceRequest.status_id]);

    if (statusResult.rows.length === 0) {
      return res.status(500).json({
        success: false,
        message: 'Invalid service request status'
      });
    }

    const status = statusResult.rows[0];
    if (status.is_final_status) {
      return res.status(400).json({
        success: false,
        message: `Cannot reschedule a ${status.name} service request`
      });
    }

    // Update the service request
    const updateQuery = `
      UPDATE service_requests
      SET
        requested_datetime = $1,
        requested_duration_minutes = $2,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
      RETURNING
        id,
        request_number,
        title,
        requested_datetime,
        requested_duration_minutes,
        updated_at
    `;

    const updateResult = await pool.query(updateQuery, [
      requestedDatetime,
      requestedDurationMinutes,
      id
    ]);

    const updatedRequest = updateResult.rows[0];

    logger.debug('✅ [Admin] Service request rescheduled:', updatedRequest.request_number);

    // Send WebSocket notification to client and technicians
    try {
      websocketService.notifyServiceRequestUpdate(id, {
        type: 'rescheduled',
        requestNumber: updatedRequest.request_number,
        title: updatedRequest.title,
        requestedDatetime: updatedRequest.requested_datetime,
        requestedDurationMinutes: updatedRequest.requested_duration_minutes,
        updatedAt: updatedRequest.updated_at
      });
    } catch (wsError) {
      logger.error('Failed to send WebSocket notification:', wsError);
      // Don't fail the request if WebSocket fails
    }

    // Send push notification to employees
    const sendReschedulePushNotification = async () => {
      try {
        logger.debug(`🔔 [Admin Reschedule] Starting push notification process for ${updatedRequest.request_number}`);

        // Get service request details for notification
        const detailsQuery = await pool.query(`
          SELECT
            sr.business_id,
            b.business_name
          FROM service_requests sr
          LEFT JOIN businesses b ON sr.business_id = b.id
          WHERE sr.id = $1
        `, [id]);

        const businessName = detailsQuery.rows[0]?.business_name || 'Unknown Business';

        // Format datetime for notification
        const dateObj = new Date(updatedRequest.requested_datetime);
        const dateStr = dateObj.toLocaleDateString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit'
        });

        const notificationData = {
          title: '📅 Service Request Rescheduled (Admin)',
          body: `Admin rescheduled ${updatedRequest.title || 'Service Request'} #${updatedRequest.request_number} (${businessName}) to ${dateStr}`,
          icon: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
          badge: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
          vibrate: [200, 100, 200],
          requireInteraction: false,
          tag: `service-request-reschedule-${id}`,
          renotify: true,
          data: {
            type: 'service_request_rescheduled',
            serviceRequestId: id,
            requestNumber: updatedRequest.request_number,
            businessName: businessName,
            title: updatedRequest.title || 'Service Request',
            requestedDatetime: updatedRequest.requested_datetime,
            requestedDurationMinutes: updatedRequest.requested_duration_minutes,
            timestamp: Date.now(),
            url: `/admin/service-requests/${id}`
          }
        };

        const { sendNotificationToEmployees, sendNotificationToUser } = await import('../../pushRoutes.js');
        logger.debug(`🔔 [Admin Reschedule] Calling sendNotificationToEmployees for ${updatedRequest.request_number}`);
        const result = await sendNotificationToEmployees(
          'service_request_updated',
          notificationData,
          'view.service_requests.enable'
        );
        logger.debug(`✅ [Admin Reschedule] Push notification result for ${updatedRequest.request_number}:`, result);
      } catch (notificationError) {
        logger.error(`⚠️ [Admin Reschedule] Failed to send push notification for ${updatedRequest.request_number}:`, notificationError);
        // Don't fail the request if notification fails
      }
    };

    // Send push notification asynchronously
    sendReschedulePushNotification();

    // Also send push notification to the client
    const sendClientPushNotification = async () => {
      try {
        logger.debug(`🔔 [Admin Reschedule] Starting client push notification for ${updatedRequest.request_number}`);

        // Get client ID for this service request
        const clientQuery = await pool.query(`
          SELECT client_id, business_id
          FROM service_requests
          WHERE id = $1
        `, [id]);

        const clientId = clientQuery.rows[0]?.client_id;
        if (!clientId) {
          logger.warn(`⚠️ [Admin Reschedule] No client ID found for ${updatedRequest.request_number}`);
          return;
        }

        // Format datetime for notification
        const dateObj = new Date(updatedRequest.requested_datetime);
        const dateStr = dateObj.toLocaleDateString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit'
        });

        const clientNotificationData = {
          title: '📅 Service Request Rescheduled',
          body: `Your service request "${updatedRequest.title || 'Service Request'}" #${updatedRequest.request_number} has been rescheduled to ${dateStr}`,
          icon: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
          badge: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
          vibrate: [200, 100, 200],
          requireInteraction: false,
          tag: `service-request-reschedule-client-${id}`,
          renotify: true,
          data: {
            type: 'service_request_rescheduled',
            serviceRequestId: id,
            requestNumber: updatedRequest.request_number,
            title: updatedRequest.title || 'Service Request',
            requestedDatetime: updatedRequest.requested_datetime,
            requestedDurationMinutes: updatedRequest.requested_duration_minutes,
            timestamp: Date.now(),
            url: `/service-requests/${id}`
          }
        };

        logger.debug(`🔔 [Admin Reschedule] Calling sendNotificationToUser for client ${clientId}`);
        const result = await sendNotificationToUser(clientId, clientNotificationData, false);
        logger.debug(`✅ [Admin Reschedule] Client push notification result for ${updatedRequest.request_number}:`, result);
      } catch (notificationError) {
        logger.error(`⚠️ [Admin Reschedule] Failed to send client push notification for ${updatedRequest.request_number}:`, notificationError);
        // Don't fail the request if notification fails
      }
    };

    // Send client push notification asynchronously
    sendClientPushNotification();

    res.json({
      success: true,
      message: 'Service request rescheduled successfully',
      data: updatedRequest
    });

  } catch (error) {
    logger.error('❌ [Admin] Error rescheduling service request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to reschedule service request'
    });
  }
});

export default router;
