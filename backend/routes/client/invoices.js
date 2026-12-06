import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { clientContextMiddleware } from '../../middleware/clientMiddleware.js';
import { withClientName, getManualEntryStarts } from '../../services/invoiceDisplay.js';
import { resolveSortParameters } from '../../utils/sortValidation.js';

// Create composite middleware for client routes
const authenticateClient = [authMiddleware, clientContextMiddleware];

const router = express.Router();

/**
 * GET /api/client/invoices
 * List all invoices for the authenticated client's business
 */
router.get('/', authenticateClient, async (req, res) => {
  const pool = await getPool();
  const clientId = req.user.clientId;

  console.log('📋 Client invoices request - clientId:', clientId);

  try {

    const {
      page = 1,
      limit = 20,
      paymentStatus,
      sortBy = 'issue_date',
      sortOrder = 'DESC',
    } = req.query;

    const { safeSortBy, safeSortOrder } = resolveSortParameters({
      sortBy,
      sortOrder,
      allowedSortBy: ['issue_date', 'due_date', 'payment_date', 'created_at', 'updated_at', 'invoice_number', 'payment_status', 'total_amount'],
      defaultSortBy: 'issue_date'
    });

    const offset = (parseInt(page) - 1) * parseInt(limit);

    // Build WHERE clause
    const conditions = ['u.id = $1']; // Filter by user
    const params = [clientId];
    let paramIndex = 2;

    if (paymentStatus && paymentStatus !== 'all') {
      conditions.push(`i.payment_status = $${paramIndex}`);
      params.push(paymentStatus);
      paramIndex++;
    }

    const whereClause = conditions.join(' AND ');

    // Count query
    const countQuery = `
      SELECT COUNT(*)
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN users u ON b.id = u.business_id
      WHERE ${whereClause}
    `;

    const countResult = await pool.query(countQuery, params.slice(0, paramIndex - 1));
    const totalCount = parseInt(countResult.rows[0].count);

    // Main query
    const query = `
      SELECT
        i.id,
        i.invoice_number,
        i.subtotal,
        i.tax_rate,
        i.tax_amount,
        i.total_amount,
        i.issue_date,
        i.due_date,
        i.payment_date,
        i.payment_status,
        i.payment_method,
        i.stripe_payment_intent_id,
        i.work_description,
        sr.request_number,
        sr.title as service_title
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN users u ON b.id = u.business_id
      JOIN service_requests sr ON i.service_request_id = sr.id
      WHERE ${whereClause}
      ORDER BY i.${safeSortBy} ${safeSortOrder}
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    params.push(parseInt(limit), offset);

    const result = await pool.query(query, params);

    console.log('📋 Found invoices for client:', result.rows.length);

    res.json({
      success: true,
      data: {
        invoices: result.rows,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          totalCount,
          totalPages: Math.ceil(totalCount / parseInt(limit)),
        },
      },
    });
  } catch (error) {
    console.error('❌ Error fetching client invoices:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch invoices',
      message: error.message,
    });
  }
});

/**
 * Build the invoice-detail payload from the stored row. Past invoices keep the
 * snapshots written at generation time (original_cost_estimate,
 * actual_hours_breakdown, rate_tiers_snapshot): they are returned untouched and
 * NEVER recomputed, so changes to rates, tiers or the first-engagement offer
 * cannot alter historical invoices.
 */
/**
 * The pricing-override reason and who set it are internal notes: clients only
 * learn that pricing was adjusted. Returns the SAME object when there is nothing to hide.
 */
export const stripInternalOverrideNotes = (breakdown) => {
  const ov = breakdown && typeof breakdown === 'object' ? breakdown.override : null;
  if (!ov || typeof ov !== 'object' || (!('reason' in ov) && !('setByName' in ov) && !('setAt' in ov))) return breakdown;
  const { reason: _reason, setByName: _setByName, setByEmployeeId: _setById, setAt: _setAt, ...publicOverride } = ov;
  return { ...breakdown, override: publicOverride };
};

export const buildInvoiceDetailPayload = (invoiceData, companyInfo, manualEntryStarts = []) => {
  const actualHoursBreakdown = stripInternalOverrideNotes(invoiceData.actual_hours_breakdown || null);
  const invoice = actualHoursBreakdown === (invoiceData.actual_hours_breakdown || null)
    ? invoiceData
    : { ...invoiceData, actual_hours_breakdown: actualHoursBreakdown };
  return {
    invoice,
    companyInfo,
    costEstimate: invoiceData.original_cost_estimate || null,
    actualHoursBreakdown,
    manualEntryStarts
  };
};

/**
 * Handler factory for GET /api/client/invoices/:id (getPool injected for tests).
 * Get a single invoice with full details
 */
export const makeClientInvoiceDetailHandler = (getPoolFn) => async (req, res) => {
  const pool = await getPoolFn();
  const clientId = req.user.clientId;
  const { id } = req.params;

  try {
    const query = `
      SELECT
        i.*,
        b.business_name,
        b.is_individual,
        b.rate_category_id,
        sr.request_number,
        sr.title as service_title,
        sr.description as service_description,
        sr.created_at as service_created_at,
        sr.closed_at as service_completed_at,
        sr.requested_datetime,
        sr.requested_duration_minutes,
        sr.primary_contact_name,
        sr.primary_contact_phone,
        sr.resolution_summary,
        st.name as service_type,
        sl.location_name,
        sl.street_address_1,
        sl.street_address_2,
        sl.city,
        sl.state,
        sl.zip_code,
        e.first_name as technician_first_name,
        e.last_name as technician_last_name,
        cu.first_name as client_first_name,
        cu.last_name as client_last_name
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN users u ON b.id = u.business_id
      JOIN service_requests sr ON i.service_request_id = sr.id
      LEFT JOIN users cu ON sr.client_id = cu.id
      LEFT JOIN service_types st ON sr.service_type_id = st.id
      LEFT JOIN service_locations sl ON sr.service_location_id = sl.id
      LEFT JOIN employees e ON sr.closed_by_employee_id = e.id
      WHERE i.id = $1 AND u.id = $2
    `;

    const result = await pool.query(query, [id, clientId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Invoice not found',
      });
    }

    const invoiceData = withClientName(result.rows[0]);
    const manualEntryStarts = await getManualEntryStarts(pool.query.bind(pool), invoiceData.service_request_id);

    // Get company settings for invoice header
    const settingsQuery = `
      SELECT setting_key, setting_value
      FROM company_settings
      WHERE setting_key IN (
        'company_name',
        'company_address',
        'company_city',
        'company_state',
        'company_zip',
        'company_phone',
        'company_email'
      )
    `;
    const settingsResult = await pool.query(settingsQuery);
    const companyInfo = {};
    settingsResult.rows.forEach((row) => {
      companyInfo[row.setting_key] = row.setting_value;
    });

    res.json({
      success: true,
      data: buildInvoiceDetailPayload(invoiceData, companyInfo, manualEntryStarts),
    });
  } catch (error) {
    console.error('❌ Error fetching invoice details:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch invoice details',
      message: error.message,
    });
  }
};

router.get('/:id', authenticateClient, makeClientInvoiceDetailHandler(getPool));

/**
 * GET /api/client/invoices/summary/stats
 * Get invoice summary statistics for the client
 */
router.get('/summary/stats', authenticateClient, async (req, res) => {
  const pool = await getPool();
  const clientId = req.user.clientId;

  try {
    const query = `
      SELECT
        COUNT(*) as total_invoices,
        COUNT(*) FILTER (WHERE payment_status = 'pending') as pending_count,
        COUNT(*) FILTER (WHERE payment_status = 'paid') as paid_count,
        COUNT(*) FILTER (WHERE payment_status = 'overdue') as overdue_count,
        COALESCE(SUM(total_amount) FILTER (WHERE payment_status = 'pending'), 0) as pending_amount,
        COALESCE(SUM(total_amount) FILTER (WHERE payment_status = 'paid'), 0) as paid_amount,
        COALESCE(SUM(total_amount) FILTER (WHERE payment_status = 'overdue'), 0) as overdue_amount
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN users u ON b.id = u.business_id
      WHERE u.id = $1
    `;

    const result = await pool.query(query, [clientId]);

    res.json({
      success: true,
      data: result.rows[0],
    });
  } catch (error) {
    console.error('❌ Error fetching invoice stats:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch invoice statistics',
      message: error.message,
    });
  }
});

export default router;
