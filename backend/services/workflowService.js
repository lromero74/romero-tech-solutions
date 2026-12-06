import { getPool } from '../config/database.js';
import { generateTokensForEmployees, expireTokens } from '../utils/workflowTokens.js';
import {
  sendServiceRequestAcknowledgmentEmail,
  sendServiceRequestAcknowledgedClientEmail,
  sendServiceRequestStartLinkEmail,
  sendServiceRequestStartReminderEmail,
  sendServiceRequestStartedClientEmail,
  sendServiceRequestStartedAdminEmail,
  sendServiceRequestCloseLinkEmail,
  sendServiceRequestClosedClientEmail,
  sendServiceRequestClosedAdminEmail
} from './workflowEmailService.js';
import { sendServiceRequestRatingEmail } from './emailService.js';
import crypto from 'crypto';

/**
 * Get employees by roles for notifications
 */
export async function getEmployeesByRoles(roles) {
  const pool = await getPool();

  const query = `
    SELECT
      e.id,
      e.email,
      e.first_name,
      r.name as role_name
    FROM employees e
    JOIN employee_roles er ON e.id = er.employee_id
    JOIN roles r ON er.role_id = r.id
    WHERE r.name = ANY($1)
      AND e.is_active = true
      AND e.soft_delete = false
    GROUP BY e.id, e.email, e.first_name, r.name
  `;

  const result = await pool.query(query, [roles]);
  return result.rows;
}

/**
 * Initialize workflow for a new service request
 */
export async function initializeServiceRequestWorkflow(serviceRequestId, serviceRequestData) {
  console.log(`🔄 Initializing workflow for service request: ${serviceRequestData.requestNumber}`);

  try {
    // Get employees with executive, admin, and technician roles
    const employees = await getEmployeesByRoles(['executive', 'admin', 'technician']);

    if (employees.length === 0) {
      console.warn('⚠️ No employees found with executive, admin, or technician roles');
      return;
    }

    // Generate unique acknowledgment tokens for each employee
    const tokens = await generateTokensForEmployees(
      serviceRequestId,
      'acknowledge',
      employees,
      0, // First attempt
      new Date(Date.now() + 2 * 60 * 1000) // Expires in 2 minutes
    );

    console.log(`📧 Sending acknowledgment emails to ${tokens.length} employees`);

    // Send acknowledgment email to each employee
    for (const tokenData of tokens) {
      await sendServiceRequestAcknowledgmentEmail({
        serviceRequestData,
        employee: {
          email: tokenData.employeeEmail,
          firstName: tokenData.firstName
        },
        acknowledgeToken: tokenData.token
      });
    }

    // Log notifications
    await logNotifications(serviceRequestId, 'service_request_created', tokens, 0);

    console.log(`✅ Workflow initialized for service request ${serviceRequestData.requestNumber}`);
  } catch (error) {
    console.error('❌ Error initializing service request workflow:', error);
    throw error;
  }
}

/**
 * Pure decision: does a scheduled reminder still apply, given the REAL request row?
 * kind: 'acknowledgment' | 'start'.
 * row: { status_name, acknowledged_at, started_at, closed_at, soft_delete }
 * Returns { applies, reason, targetState } where targetState is the workflow
 * current_state the workflow row should be reconciled to (null = keep state).
 * The in-app admin routes update service_requests without advancing the workflow
 * row, so the workflow row alone cannot be trusted to decide.
 */
export function reminderStillApplies(row, kind) {
  if (!row) return { applies: false, reason: 'request_missing', targetState: null };
  const status = String(row.status_name || '').trim().toLowerCase();
  if (row.soft_delete) return { applies: false, reason: 'soft_deleted', targetState: null };
  if (status === 'cancelled') return { applies: false, reason: 'cancelled', targetState: 'cancelled' };
  if (row.closed_at || status === 'closed' || status === 'completed') {
    return { applies: false, reason: 'closed', targetState: 'closed' };
  }
  if (row.started_at || ['started', 'in progress', 'paused'].includes(status)) {
    return { applies: false, reason: 'started', targetState: 'started' };
  }
  if (kind === 'acknowledgment' && (row.acknowledged_at || status === 'acknowledged')) {
    return { applies: false, reason: 'acknowledged', targetState: 'acknowledged' };
  }
  return { applies: true, reason: 'pending', targetState: null };
}

/**
 * Scheduler guard: re-read the real request; if the reminder no longer applies,
 * reconcile the workflow row to the true state (clearing the schedule) and return false.
 * Returns true when the reminder should be sent. Pool is injectable for tests.
 */
export async function guardReminder(serviceRequestId, kind, poolArg) {
  const pool = poolArg || await getPool();
  const { rows } = await pool.query(`
    SELECT sr.acknowledged_at, sr.acknowledged_by_employee_id, sr.started_at,
           sr.closed_at, sr.soft_delete, srs.name AS status_name
    FROM service_requests sr
    LEFT JOIN service_request_statuses srs ON srs.id = sr.status_id
    WHERE sr.id = $1
  `, [serviceRequestId]);
  const row = rows[0];
  const decision = reminderStillApplies(row, kind);
  if (decision.applies) return true;

  await pool.query(`
    UPDATE service_request_workflow_state
    SET
      current_state = COALESCE($2, current_state),
      acknowledged_by_employee_id = COALESCE(acknowledged_by_employee_id, $3),
      acknowledged_at = COALESCE(acknowledged_at, $4),
      started_at = COALESCE(started_at, $5),
      next_scheduled_action = NULL,
      next_scheduled_action_at = NULL
    WHERE service_request_id = $1
  `, [
    serviceRequestId,
    decision.targetState,
    row?.acknowledged_by_employee_id || null,
    row?.acknowledged_at || null,
    row?.started_at || null
  ]);
  console.log(`🧹 Skipped ${kind} reminder for ${serviceRequestId}: request is ${decision.reason}; workflow reconciled to ${decision.targetState || 'unchanged state'}`);
  return false;
}

/**
 * Atomically claim the transition out of the given states. Returns true when this
 * call advanced the workflow row (caller should notify), false when the row is
 * missing or already advanced (e.g. emailed link used first) so emails are not doubled.
 */
async function claimTransition(pool, serviceRequestId, fromStates, setSql, params) {
  const upd = await pool.query(`
    UPDATE service_request_workflow_state
    SET ${setSql}
    WHERE service_request_id = $${params.length + 1} AND current_state = ANY($${params.length + 2})
    RETURNING id
  `, [...params, serviceRequestId, fromStates]);
  return upd.rows.length > 0;
}

/**
 * Handle acknowledgment timeout (resend notifications)
 */
export async function handleAcknowledgmentTimeout(serviceRequestId, retryAttempt) {
  const pool = await getPool();

  console.log(`⏰ Handling acknowledgment timeout for service request (attempt ${retryAttempt})`);

  try {
    // Get service request data
    const srQuery = `
      SELECT
        sr.id,
        sr.request_number,
        sr.title,
        sr.description,
        u.first_name as client_first_name,
        u.last_name as client_last_name
      FROM service_requests sr
      JOIN users u ON sr.client_id = u.id
      WHERE sr.id = $1
    `;
    const srResult = await pool.query(srQuery, [serviceRequestId]);

    if (srResult.rows.length === 0) {
      console.error('Service request not found');
      return;
    }

    const serviceRequestData = srResult.rows[0];

    // Expire old tokens from previous attempt
    await expireTokens(serviceRequestId, 'acknowledge', retryAttempt - 1);

    // Get employees with executive, admin, and technician roles
    const employees = await getEmployeesByRoles(['executive', 'admin', 'technician']);

    // Generate new tokens
    const tokens = await generateTokensForEmployees(
      serviceRequestId,
      'acknowledge',
      employees,
      retryAttempt,
      new Date(Date.now() + 2 * 60 * 1000) // Expires in 2 minutes
    );

    console.log(`📧 Resending acknowledgment emails to ${tokens.length} employees (attempt ${retryAttempt})`);

    // Resend acknowledgment emails
    for (const tokenData of tokens) {
      await sendServiceRequestAcknowledgmentEmail({
        serviceRequestData: {
          requestNumber: serviceRequestData.request_number,
          title: serviceRequestData.title,
          description: serviceRequestData.description,
          clientName: `${serviceRequestData.client_first_name} ${serviceRequestData.client_last_name}`
        },
        employee: {
          email: tokenData.employeeEmail,
          firstName: tokenData.firstName
        },
        acknowledgeToken: tokenData.token,
        isRetry: true,
        retryAttempt
      });
    }

    // Update workflow state
    await pool.query(`
      UPDATE service_request_workflow_state
      SET
        acknowledgment_reminder_count = $1,
        last_acknowledgment_reminder_sent_at = CURRENT_TIMESTAMP,
        next_scheduled_action_at = CURRENT_TIMESTAMP + INTERVAL '2 minutes'
      WHERE service_request_id = $2
    `, [retryAttempt, serviceRequestId]);

    // Log notifications
    await logNotifications(serviceRequestId, 'acknowledgment_timeout', tokens, retryAttempt);

    console.log(`✅ Acknowledgment timeout handled (attempt ${retryAttempt})`);
  } catch (error) {
    console.error('❌ Error handling acknowledgment timeout:', error);
    throw error;
  }
}

/**
 * Handle service request acknowledgment
 */
export async function handleServiceRequestAcknowledged(serviceRequestId, employeeId, poolArg) {
  const pool = poolArg || await getPool();

  console.log(`✅ Service request acknowledged by employee ${employeeId}`);

  try {
    // Update workflow state (idempotent: only the first acknowledgment advances + notifies)
    const claimed = await claimTransition(pool, serviceRequestId, ['pending_acknowledgment'], `
        current_state = 'acknowledged',
        acknowledged_by_employee_id = $1,
        acknowledged_at = CURRENT_TIMESTAMP,
        next_scheduled_action = 'send_start_reminder',
        next_scheduled_action_at = CURRENT_TIMESTAMP + INTERVAL '10 minutes'
    `, [employeeId]);
    if (!claimed) {
      console.log('ℹ️ Acknowledgment already processed (or no workflow row); skipping notifications');
      return { skipped: true };
    }

    // Expire all unused acknowledgment tokens
    await expireTokens(serviceRequestId, 'acknowledge');

    // Get service request and employee data
    const dataQuery = `
      SELECT
        sr.id,
        sr.request_number,
        sr.title,
        sr.description,
        u.email as client_email,
        u.first_name as client_first_name,
        u.last_name as client_last_name,
        e.id as employee_id,
        e.email as employee_email,
        e.first_name as employee_first_name,
        e.last_name as employee_last_name
      FROM service_requests sr
      JOIN users u ON sr.client_id = u.id
      JOIN employees e ON e.id = $1
      WHERE sr.id = $2
    `;
    const dataResult = await pool.query(dataQuery, [employeeId, serviceRequestId]);
    const data = dataResult.rows[0];

    // 1. Send email to client
    await sendServiceRequestAcknowledgedClientEmail({
      serviceRequestData: {
        requestNumber: data.request_number,
        title: data.title,
        description: data.description
      },
      client: {
        email: data.client_email,
        firstName: data.client_first_name
      },
      employee: {
        firstName: data.employee_first_name,
        lastName: data.employee_last_name
      }
    });

    // 2. Generate start token for acknowledging employee (no expiration)
    const startTokens = await generateTokensForEmployees(
      serviceRequestId,
      'start',
      [{ id: employeeId, email: data.employee_email, first_name: data.employee_first_name }],
      0,
      null // No expiration
    );

    // 3. Send start link to acknowledging employee
    await sendServiceRequestStartLinkEmail({
      serviceRequestData: {
        requestNumber: data.request_number,
        title: data.title,
        description: data.description
      },
      employee: {
        email: data.employee_email,
        firstName: data.employee_first_name
      },
      startToken: startTokens[0].token
    });

    // Log notifications
    await logNotification(serviceRequestId, 'acknowledged', 'client', null, data.client_email);
    await logNotification(serviceRequestId, 'acknowledged', 'employee', employeeId, data.employee_email);

    console.log(`✅ Acknowledgment processed successfully`);
  } catch (error) {
    console.error('❌ Error handling service request acknowledgment:', error);
    throw error;
  }
}

/**
 * Handle start timeout (send reminder)
 */
export async function handleStartTimeout(serviceRequestId, retryAttempt) {
  const pool = await getPool();

  console.log(`⏰ Handling start timeout for service request (attempt ${retryAttempt})`);

  try {
    // Get workflow state and service request data
    const query = `
      SELECT
        ws.acknowledged_by_employee_id,
        sr.request_number,
        sr.title,
        sr.description,
        e.email as employee_email,
        e.first_name as employee_first_name
      FROM service_request_workflow_state ws
      JOIN service_requests sr ON ws.service_request_id = sr.id
      JOIN employees e ON ws.acknowledged_by_employee_id = e.id
      WHERE ws.service_request_id = $1
    `;
    const result = await pool.query(query, [serviceRequestId]);

    if (result.rows.length === 0) {
      console.error('Service request or workflow state not found');
      return;
    }

    const data = result.rows[0];

    // Send reminder email
    await sendServiceRequestStartReminderEmail({
      serviceRequestData: {
        requestNumber: data.request_number,
        title: data.title,
        description: data.description
      },
      employee: {
        email: data.employee_email,
        firstName: data.employee_first_name
      },
      retryAttempt
    });

    // Update workflow state
    await pool.query(`
      UPDATE service_request_workflow_state
      SET
        start_reminder_count = $1,
        last_start_reminder_sent_at = CURRENT_TIMESTAMP,
        next_scheduled_action_at = CURRENT_TIMESTAMP + INTERVAL '10 minutes'
      WHERE service_request_id = $2
    `, [retryAttempt, serviceRequestId]);

    // Log notification
    await logNotification(
      serviceRequestId,
      'start_timeout',
      'employee',
      data.acknowledged_by_employee_id,
      data.employee_email
    );

    console.log(`✅ Start reminder sent (attempt ${retryAttempt})`);
  } catch (error) {
    console.error('❌ Error handling start timeout:', error);
    throw error;
  }
}

/**
 * Handle service request started
 */
export async function handleServiceRequestStarted(serviceRequestId, employeeId, poolArg) {
  const pool = poolArg || await getPool();

  console.log(`🚀 Service request started by employee ${employeeId}`);

  try {
    // Update workflow state (idempotent: only the first start advances + notifies)
    const claimed = await claimTransition(pool, serviceRequestId, ['pending_acknowledgment', 'acknowledged'], `
        current_state = 'started',
        started_by_employee_id = $1,
        started_at = CURRENT_TIMESTAMP,
        next_scheduled_action = NULL,
        next_scheduled_action_at = NULL
    `, [employeeId]);
    if (!claimed) {
      console.log('ℹ️ Start already processed (or no workflow row); skipping notifications');
      return { skipped: true };
    }

    // Get service request data
    const dataQuery = `
      SELECT
        sr.request_number,
        sr.title,
        sr.description,
        u.email as client_email,
        u.first_name as client_first_name,
        e.email as employee_email,
        e.first_name as employee_first_name
      FROM service_requests sr
      JOIN users u ON sr.client_id = u.id
      JOIN employees e ON e.id = $1
      WHERE sr.id = $2
    `;
    const dataResult = await pool.query(dataQuery, [employeeId, serviceRequestId]);
    const data = dataResult.rows[0];

    // 1. Send email to client
    await sendServiceRequestStartedClientEmail({
      serviceRequestData: {
        requestNumber: data.request_number,
        title: data.title
      },
      client: {
        email: data.client_email,
        firstName: data.client_first_name
      },
      employee: {
        firstName: data.employee_first_name
      }
    });

    // 2. Send email to executives and admins
    const admins = await getEmployeesByRoles(['executive', 'admin']);
    for (const admin of admins) {
      await sendServiceRequestStartedAdminEmail({
        serviceRequestData: {
          requestNumber: data.request_number,
          title: data.title
        },
        admin: {
          email: admin.email,
          firstName: admin.first_name
        },
        employee: {
          firstName: data.employee_first_name
        }
      });
    }

    // 3. Generate close token for employee (no expiration)
    const closeTokens = await generateTokensForEmployees(
      serviceRequestId,
      'close',
      [{ id: employeeId, email: data.employee_email, first_name: data.employee_first_name }],
      0,
      null
    );

    // 4. Send close link to employee
    await sendServiceRequestCloseLinkEmail({
      serviceRequestData: {
        requestNumber: data.request_number,
        title: data.title
      },
      employee: {
        email: data.employee_email,
        firstName: data.employee_first_name
      },
      closeToken: closeTokens[0].token
    });

    // Log notifications
    await logNotification(serviceRequestId, 'started', 'client', null, data.client_email);
    for (const admin of admins) {
      await logNotification(serviceRequestId, 'started', 'employee', admin.id, admin.email);
    }

    console.log(`✅ Service request started notifications sent`);
  } catch (error) {
    console.error('❌ Error handling service request started:', error);
    throw error;
  }
}

/**
 * Handle service request closed
 */
export async function handleServiceRequestClosed(serviceRequestId, employeeId, closeReasonId) {
  const pool = await getPool();

  console.log(`✅ Service request closed by employee ${employeeId}`);

  try {
    // Update workflow state
    await pool.query(`
      UPDATE service_request_workflow_state
      SET
        current_state = 'closed',
        completed_by_employee_id = $1,
        completed_at = CURRENT_TIMESTAMP
      WHERE service_request_id = $2
    `, [employeeId, serviceRequestId]);

    // Get service request data
    const dataQuery = `
      SELECT
        sr.id,
        sr.request_number,
        sr.title,
        sr.completed_date,
        u.id as client_id,
        u.email as client_email,
        u.first_name as client_first_name,
        cr.reason_name as close_reason
      FROM service_requests sr
      JOIN users u ON sr.client_id = u.id
      LEFT JOIN service_request_closure_reasons cr ON cr.id = $1
      WHERE sr.id = $2
    `;
    const dataResult = await pool.query(dataQuery, [closeReasonId, serviceRequestId]);
    const data = dataResult.rows[0];

    // 1. Send email to client
    await sendServiceRequestClosedClientEmail({
      serviceRequestData: {
        requestNumber: data.request_number,
        title: data.title,
        closeReason: data.close_reason
      },
      client: {
        email: data.client_email,
        firstName: data.client_first_name
      }
    });

    // 2. Create rating record and send rating request email
    try {
      // Generate unique rating token
      const ratingToken = crypto.randomBytes(32).toString('hex');
      const tokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days

      // Create rating record
      await pool.query(`
        INSERT INTO service_ratings (
          service_request_id,
          client_id,
          rating_token,
          token_expires_at
        ) VALUES ($1, $2, $3, $4)
        ON CONFLICT (service_request_id) DO NOTHING
      `, [serviceRequestId, data.client_id, ratingToken, tokenExpiresAt]);

      // Send rating request email
      await sendServiceRequestRatingEmail({
        serviceRequestData: {
          requestNumber: data.request_number,
          title: data.title,
          completedDate: data.completed_date
        },
        client: {
          email: data.client_email,
          firstName: data.client_first_name
        },
        ratingToken
      });

      console.log(`📧 Rating request email sent to client ${data.client_email}`);
    } catch (ratingError) {
      // Don't fail the whole workflow if rating email fails
      console.error('⚠️ Failed to send rating request (service request still closed):', ratingError);
    }

    // 3. Send email to executives and admins
    const admins = await getEmployeesByRoles(['executive', 'admin']);
    for (const admin of admins) {
      await sendServiceRequestClosedAdminEmail({
        serviceRequestData: {
          requestNumber: data.request_number,
          title: data.title,
          closeReason: data.close_reason
        },
        admin: {
          email: admin.email,
          firstName: admin.first_name
        }
      });
    }

    // Log notifications
    await logNotification(serviceRequestId, 'closed', 'client', null, data.client_email);
    for (const admin of admins) {
      await logNotification(serviceRequestId, 'closed', 'employee', admin.id, admin.email);
    }

    console.log(`✅ Service request closed notifications sent`);
  } catch (error) {
    console.error('❌ Error handling service request closed:', error);
    throw error;
  }
}

/**
 * Log notification to database
 */
async function logNotification(serviceRequestId, triggerEvent, recipientType, employeeId, email) {
  const pool = await getPool();

  try {
    await pool.query(`
      INSERT INTO workflow_notification_log (
        service_request_id,
        trigger_event,
        notification_type,
        recipient_employee_id,
        recipient_email,
        recipient_type
      ) VALUES ($1, $2, 'email', $3, $4, $5)
    `, [serviceRequestId, triggerEvent, employeeId, email, recipientType]);
  } catch (error) {
    console.error('Error logging notification:', error);
  }
}

/**
 * Log multiple notifications
 */
async function logNotifications(serviceRequestId, triggerEvent, tokens, retryAttempt) {
  for (const token of tokens) {
    await logNotification(serviceRequestId, triggerEvent, 'employee', token.employeeId, token.employeeEmail);
  }
}
