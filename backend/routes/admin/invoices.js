import express from 'express';
import { getPool } from '../../config/database.js';
import { websocketService } from '../../services/websocketService.js';
import { withClientName, getManualEntryStarts } from '../../services/invoiceDisplay.js';
import { resolveSortParameters } from '../../utils/sortValidation.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import { mintPayToken, buildPayUrl, tokenFingerprint, PAYABLE_STATUSES } from '../../services/invoicePayTokens.js';
import logger from '../../utils/logger.js';
import { qualifyReferralOnInvoicePaid, voidRewardsForInvoice } from '../../services/referralService.js';

const router = express.Router();

/**
 * Handler factory for GET /api/admin/invoices/:id (getPool injected for tests).
 * Get invoice by ID with full details
 */
export const makeAdminInvoiceDetailHandler = (getPoolFn) => async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPoolFn();

    const query = `
      SELECT
        i.*,
        b.business_name,
        b.is_individual,
        sr.primary_contact_name,
        sr.primary_contact_email,
        sr.primary_contact_phone,
        sr.description as service_description,
        sr.resolution_summary,
        sr.requested_datetime,
        sr.requested_duration_minutes,
        COALESCE(sl.street_address_1, sl.street) as street_address,
        sl.city,
        sl.state,
        sl.zip_code,
        sr.request_number,
        sr.title as service_title,
        sr.created_at as service_created_at,
        sr.closed_at as service_completed_at,
        st.name as service_type,
        cu.first_name as client_first_name,
        cu.last_name as client_last_name
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN service_requests sr ON i.service_request_id = sr.id
      LEFT JOIN users cu ON sr.client_id = cu.id
      LEFT JOIN service_types st ON sr.service_type_id = st.id
      LEFT JOIN service_locations sl ON sr.service_location_id = sl.id
      WHERE i.id = $1
    `;

    const result = await pool.query(query, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Invoice not found'
      });
    }

    const invoiceData = withClientName(result.rows[0]);
    const manualEntryStarts = await getManualEntryStarts(pool.query.bind(pool), invoiceData.service_request_id);

    // Use stored snapshots (calculated at invoice generation time)
    // This ensures historical invoices remain unchanged even if rate schedules are modified
    const costEstimate = invoiceData.original_cost_estimate || null;
    const actualHoursBreakdown = invoiceData.actual_hours_breakdown || null;

    // Get company settings for invoice header
    const settingsQuery = `SELECT setting_key, setting_value FROM company_settings`;
    const settingsResult = await pool.query(settingsQuery);
    const companyInfo = {};
    settingsResult.rows.forEach(row => {
      companyInfo[row.setting_key] = row.setting_value;
    });

    res.json({
      success: true,
      data: {
        invoice: invoiceData,
        companyInfo,
        costEstimate,
        actualHoursBreakdown,
        manualEntryStarts
      }
    });

  } catch (error) {
    console.error('Error fetching invoice:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch invoice',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
};

router.get('/invoices/:id', makeAdminInvoiceDetailHandler(getPool));

/**
 * GET /api/admin/invoices
 * List invoices with filtering and pagination
 */
router.get('/invoices', async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      paymentStatus,
      businessId,
      dueDateFrom,
      dueDateTo,
      paymentDateFrom,
      paymentDateTo,
      sortBy = 'issue_date',
      sortOrder = 'DESC'
    } = req.query;
    const { safeSortBy, safeSortOrder } = resolveSortParameters({
      sortBy,
      sortOrder,
      allowedSortBy: ['invoice_number', 'issue_date', 'due_date', 'payment_date', 'payment_status', 'total_amount', 'created_at', 'updated_at'],
      defaultSortBy: 'issue_date'
    });

    const pool = await getPool();
    const offset = (parseInt(page) - 1) * parseInt(limit);

    // Build WHERE clause
    const conditions = [];
    const params = [];
    let paramIndex = 1;

    if (paymentStatus && paymentStatus !== 'all') {
      conditions.push(`i.payment_status = $${paramIndex}`);
      params.push(paymentStatus);
      paramIndex++;
    }

    if (businessId) {
      conditions.push(`i.business_id = $${paramIndex}`);
      params.push(businessId);
      paramIndex++;
    }

    if (dueDateFrom) {
      conditions.push(`i.due_date >= $${paramIndex}`);
      params.push(dueDateFrom);
      paramIndex++;
    }

    if (dueDateTo) {
      conditions.push(`i.due_date <= $${paramIndex}`);
      params.push(dueDateTo);
      paramIndex++;
    }

    if (paymentDateFrom) {
      conditions.push(`i.payment_date >= $${paramIndex}`);
      params.push(paymentDateFrom);
      paramIndex++;
    }

    if (paymentDateTo) {
      conditions.push(`i.payment_date <= $${paramIndex}`);
      params.push(paymentDateTo);
      paramIndex++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Main query
    const query = `
      SELECT
        i.id,
        i.invoice_number,
        i.issue_date,
        i.due_date,
        i.payment_date,
        i.payment_status,
        i.total_amount,
        i.is_first_service_request,
        b.business_name,
        sr.request_number,
        sr.title as service_title
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN service_requests sr ON i.service_request_id = sr.id
      ${whereClause}
      ORDER BY i.${safeSortBy} ${safeSortOrder}
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    params.push(parseInt(limit), offset);

    // Count query
    const countQuery = `
      SELECT COUNT(*) as total
      FROM invoices i
      ${whereClause}
    `;

    const [result, countResult] = await Promise.all([
      pool.query(query, params),
      pool.query(countQuery, params.slice(0, -2)) // Remove limit and offset for count
    ]);

    const total = parseInt(countResult.rows[0].total);

    res.json({
      success: true,
      data: {
        invoices: result.rows,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total,
          totalPages: Math.ceil(total / parseInt(limit))
        }
      }
    });

  } catch (error) {
    console.error('Error listing invoices:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to list invoices',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * Referral side effects of a STAFF payment-status change (cash/check/manual). Never throws: an
 * invoice status update must not depend on referral code. Marking an invoice paid qualifies the
 * referral exactly like a card payment (no card fingerprint check; the staff member is recorded
 * in the audit trail). Moving an invoice away from paid voids its unused reward so a status flip
 * cannot be used to keep a reward.
 */
export async function applyReferralForStatusChange(queryFn, { invoiceId, paymentStatus, actorId }, deps = {}) {
  const qualify = deps.qualify || qualifyReferralOnInvoicePaid;
  const voidFn = deps.voidFn || voidRewardsForInvoice;
  try {
    if (paymentStatus === 'paid') {
      return await qualify(queryFn, invoiceId, { manual: true, actorId });
    }
    return await voidFn(queryFn, {
      invoiceId, reason: `invoice payment status changed to ${paymentStatus}`, event: 'reward_voided_status_change'
    });
  } catch (err) {
    logger.error(`Referral update failed for invoice ${invoiceId} (status change unaffected):`, err?.message || err);
    return null;
  }
}

/**
 * PATCH /api/admin/invoices/:id/payment-status
 * Update invoice payment status
 */
router.patch('/invoices/:id/payment-status', async (req, res) => {
  try {
    const { id } = req.params;
    const { paymentStatus, paymentDate, notes } = req.body;
    const pool = await getPool();

    if (!paymentStatus || !['due', 'pending', 'paid', 'failed', 'overdue', 'comped'].includes(paymentStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Valid payment status is required (due, pending, paid, failed, overdue, comped)'
      });
    }

    const updates = ['payment_status = $1'];
    const params = [paymentStatus];
    let paramIndex = 2;

    if (paymentDate) {
      updates.push(`payment_date = $${paramIndex}`);
      params.push(paymentDate);
      paramIndex++;
    }

    if (notes !== undefined) {
      updates.push(`notes = $${paramIndex}`);
      params.push(notes);
      paramIndex++;
    }

    params.push(id);

    const query = `
      UPDATE invoices
      SET ${updates.join(', ')}, updated_at = NOW()
      WHERE id = $${paramIndex}
      RETURNING id, invoice_number, payment_status, payment_date
    `;

    const result = await pool.query(query, params);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Invoice not found'
      });
    }

    const updatedInvoice = result.rows[0];

    await applyReferralForStatusChange((sql, p) => pool.query(sql, p), {
      invoiceId: updatedInvoice.id, paymentStatus: updatedInvoice.payment_status, actorId: req.user?.id ?? null
    });

    // Get business ID and client ID to notify the correct client
    const businessQuery = await pool.query(`
      SELECT i.business_id, u.id as client_id
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN users u ON b.id = u.business_id
      WHERE i.id = $1
      LIMIT 1
    `, [id]);

    if (businessQuery.rows.length > 0) {
      const { client_id } = businessQuery.rows[0];

      // Notify the specific client about the invoice update
      websocketService.notifyClientOfInvoiceUpdate(client_id, {
        invoiceId: updatedInvoice.id,
        invoiceNumber: updatedInvoice.invoice_number,
        paymentStatus: updatedInvoice.payment_status,
        paymentDate: updatedInvoice.payment_date,
        type: 'status_change'
      });
    }

    // Also notify admins (specialized invoice event)
    websocketService.broadcastInvoiceUpdateToAdmins({
      invoiceId: updatedInvoice.id,
      invoiceNumber: updatedInvoice.invoice_number,
      paymentStatus: updatedInvoice.payment_status,
      type: 'status_change'
    });

    // Broadcast generic entity change for cache invalidation
    websocketService.broadcastEntityUpdate('invoice', updatedInvoice.id, 'updated', {
      invoiceNumber: updatedInvoice.invoice_number,
      paymentStatus: updatedInvoice.payment_status
    });

    res.json({
      success: true,
      message: 'Invoice payment status updated successfully',
      data: updatedInvoice
    });

  } catch (error) {
    console.error('Error updating invoice payment status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update invoice payment status',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/admin/invoices/:id/pay-link
 * Mint a one-invoice pay link (revokes the previous active link) for staff to copy/send.
 * Injectable deps for tests.
 */
export const buildPayLinkHandler = ({ getPool: getPoolFn = getPool, mint = mintPayToken, logger: log = logger } = {}) =>
  async (req, res) => {
    try {
      const { id } = req.params;
      if (!UUID_RE.test(id)) return res.status(404).json({ success: false, message: 'Invoice not found' });
      const pool = await getPoolFn();
      const found = await pool.query('SELECT id, invoice_number, payment_status, total_amount FROM invoices WHERE id = $1', [id]);
      const invoice = found.rows[0];
      if (!invoice) return res.status(404).json({ success: false, message: 'Invoice not found' });
      if (!PAYABLE_STATUSES.includes(invoice.payment_status) || !(Number(invoice.total_amount) > 0)) {
        return res.status(409).json({ success: false, message: 'This invoice is not payable online (already paid, complimentary or zero total)' });
      }
      const { token, expiresAt } = await mint((text, params) => pool.query(text, params), invoice.id, {
        createdByEmployeeId: req.session?.userId || null
      });
      log.info(`🔗 Pay link minted: invoice=${invoice.id} by=${req.session?.userId} fp=${tokenFingerprint(token)}`);
      return res.json({ success: true, url: buildPayUrl(token), expiresAt });
    } catch (error) {
      log.error('Error creating invoice pay link:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to create pay link' });
    }
  };

router.post('/invoices/:id/pay-link', requirePermission('modify.invoices.enable'), buildPayLinkHandler());

export default router;
