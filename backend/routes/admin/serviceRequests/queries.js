import express from 'express';
import { logger } from '../../../utils/logger.js';
import { getPool } from '../../../config/database.js';
import filterPresetService from '../../../services/filterPresetService.js';
import {
  computeRequestPricing,
  computeCostEstimate,
  toAdminOverride,
  getBaseRateForBusiness,
  getFirstEngagementOffer,
  isFirstEngagement,
  loadActiveTiers
} from '../../../services/engagementPricing.js';
import { timezoneService } from '../../../utils/timezoneUtils.js';

const router = express.Router();

/**
 * GET /api/admin/service-requests
 * Get all service requests with full details (admin view)
 */
export const HAS_RECORDED_TIME_SQL = `EXISTS (
          SELECT 1 FROM service_request_time_entries te
          WHERE te.service_request_id = sr.id AND te.end_time IS NOT NULL
        ) AS has_recorded_time`;

router.get('/service-requests', async (req, res) => {
  try {
    const pool = await getPool();
    const {
      page = 1,
      limit = 20,
      status,
      urgency,
      priority,
      businessId,
      technicianId,
      search,
      sortBy = 'created_at',
      sortOrder = 'DESC'
    } = req.query;

    const offset = (parseInt(page) - 1) * parseInt(limit);

    // Build WHERE clause dynamically
    const conditions = ['sr.soft_delete = false'];
    const params = [];
    let paramIndex = 1;

    if (status && status !== 'all') {
      // Check if this is a preset filter (starts with *)
      if (status.startsWith('*')) {
        const presetName = status.substring(1); // Remove the * prefix
        try {
          // Fetch the preset
          const presets = await filterPresetService.getActivePresets('status');
          const preset = presets.find(p => p.name === presetName);

          if (preset) {
            // Build WHERE clause from preset criteria
            const presetClause = filterPresetService.buildWhereClause(preset.criteria);
            conditions.push(presetClause);
          } else {
            logger.warn(`Preset filter not found: ${presetName}`);
            // Fallback to exact match
            conditions.push(`LOWER(srs.name) = LOWER($${paramIndex})`);
            params.push(status);
            paramIndex++;
          }
        } catch (error) {
          logger.error('Error applying preset filter:', error);
          // Fallback to exact match
          conditions.push(`LOWER(srs.name) = LOWER($${paramIndex})`);
          params.push(status);
          paramIndex++;
        }
      } else {
        // Regular status filter (exact match)
        conditions.push(`LOWER(srs.name) = LOWER($${paramIndex})`);
        params.push(status);
        paramIndex++;
      }
    }

    if (urgency && urgency !== 'all') {
      conditions.push(`ul.id = $${paramIndex}`);
      params.push(urgency);
      paramIndex++;
    }

    if (priority && priority !== 'all') {
      conditions.push(`pl.id = $${paramIndex}`);
      params.push(priority);
      paramIndex++;
    }

    if (businessId && businessId !== 'all') {
      conditions.push(`sr.business_id = $${paramIndex}`);
      params.push(businessId);
      paramIndex++;
    }

    if (technicianId && technicianId !== 'all') {
      conditions.push(`sr.assigned_to_employee_id = $${paramIndex}`);
      params.push(technicianId);
      paramIndex++;
    }

    if (search && search.trim()) {
      const searchTerm = `%${search.trim().toLowerCase()}%`;
      conditions.push(`(
        LOWER(sr.request_number) LIKE $${paramIndex} OR
        LOWER(sr.title) LIKE $${paramIndex} OR
        LOWER(u.first_name || ' ' || u.last_name) LIKE $${paramIndex} OR
        LOWER(b.business_name) LIKE $${paramIndex}
      )`);
      params.push(searchTerm);
      paramIndex++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Validate sortBy to prevent SQL injection
    const validSortColumns = ['created_at', 'updated_at', 'request_number', 'title', 'requested_datetime', 'scheduled_datetime'];
    const safeSortBy = validSortColumns.includes(sortBy) ? sortBy : 'created_at';
    const safeSortOrder = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const query = `
      SELECT
        sr.id,
        sr.request_number,
        sr.title,
        sr.description,
        sr.requested_datetime,
        sr.requested_duration_minutes,
        sr.scheduled_datetime,
        sr.scheduled_duration_minutes,
        sr.completed_date,
        sr.created_at,
        sr.updated_at,
        sr.last_status_change,
        sr.acknowledged_at,
        sr.started_at,
        sr.closed_at,
        sr.total_work_duration_minutes,
        sr.estimated_duration_minutes,
        sr.pricing_override,
        sr.actual_duration_minutes,
        sr.client_satisfaction_rating,
        sr.requires_follow_up,
        sr.follow_up_date,
        sr.business_id,
        sr.client_id,
        sr.assigned_to_employee_id as assigned_technician_id,
        srs.name as status,
        srs.color_code as status_color,
        ul.name as urgency,
        ul.color_code as urgency_color,
        pl.name as priority,
        pl.color_code as priority_color,
        st.name as service_type,
        b.business_name,
        b.is_individual,
        sl.address_label as location_name,
        sl.street_address_1,
        sl.street_address_2,
        sl.city,
        sl.state,
        sl.zip_code,
        sl.contact_phone as location_contact_phone,
        sl.contact_person as location_contact_person,
        sl.contact_email as location_contact_email,
        CONCAT(client.first_name, ' ', client.last_name) as client_name,
        client.email as client_email,
        client.phone as client_phone,
        CONCAT(tech.first_name, ' ', tech.last_name) as technician_name,
        tech.email as technician_email,
        CONCAT(ack.first_name, ' ', ack.last_name) as acknowledged_by_name,
        CONCAT(closed.first_name, ' ', closed.last_name) as closed_by_name,
        cr.reason_name as closure_reason,
        inv.id as invoice_id,
        inv.invoice_number,
        inv.total_amount as invoice_total,
        inv.payment_status as invoice_payment_status,
        ${HAS_RECORDED_TIME_SQL},
        COUNT(*) OVER() as total_count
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
      LEFT JOIN invoices inv ON sr.id = inv.service_request_id
      ${whereClause}
      ORDER BY sr.${safeSortBy} ${safeSortOrder}
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    params.push(parseInt(limit), offset);
    const result = await pool.query(query, params);

    logger.debug('📊 [Service Requests] Query returned:', result.rows.length, 'rows');
    logger.debug('📊 [Service Requests] Sample row:', result.rows[0]);

    const totalCount = result.rows.length > 0 ? parseInt(result.rows[0].total_count) : 0;

    logger.debug('📊 [Service Requests] Total count:', totalCount);

    // Cost estimate per request, priced by the single engine
    // (services/engagementPricing.js): Pacific tiers, min 1h, 15-min rounding,
    // first-engagement offer. Tiers/offer are loaded once per list request.
    const q = (sql, params) => pool.query(sql, params);
    let estimateTiers = null;
    let estimateOffer = null;
    const rateByBusiness = new Map();
    const calculateCost = async (startUtc, businessId, clientId, createdAt, durationMinutes, override) => {
      if (!startUtc || !durationMinutes) {
        return null;
      }

      try {
        if (!estimateTiers) {
          await timezoneService.init();
          estimateTiers = await loadActiveTiers(q);
          estimateOffer = await getFirstEngagementOffer(q);
        }
        if (!rateByBusiness.has(businessId)) {
          rateByBusiness.set(businessId, getBaseRateForBusiness(q, businessId));
        }
        const rate = await rateByBusiness.get(businessId);
        const first = await isFirstEngagement(q, clientId, { createdAt });

        return computeCostEstimate({
          startUtc,
          durationMinutes,
          tiers: estimateTiers,
          baseRate: rate.baseRate,
          categoryName: rate.categoryName,
          isFirstEngagement: first,
          offer: estimateOffer,
          override
        });
      } catch (error) {
        logger.error('Error calculating cost:', error.message);
        return null;
      }
    };

    // Add cost calculations to service requests
    const serviceRequestsWithCosts = await Promise.all(
      result.rows.map(async (row) => {
        // Estimate from the requested slot (UTC instant + duration); the engine
        // converts to Pacific wall-clock itself.
        const costInfo = row.requested_datetime && row.requested_duration_minutes
          ? await calculateCost(
              new Date(row.requested_datetime),
              row.business_id,
              row.client_id,
              row.created_at,
              row.requested_duration_minutes,
              row.pricing_override
            )
          : null;

        // Build locationDetails object if location data exists
        const locationDetails = row.street_address_1 ? {
          name: row.location_name,
          street_address_1: row.street_address_1,
          street_address_2: row.street_address_2,
          city: row.city,
          state: row.state,
          zip_code: row.zip_code,
          contact_phone: row.location_contact_phone,
          contact_person: row.location_contact_person,
          contact_email: row.location_contact_email
        } : null;

        // Remove individual location fields from row to avoid duplication
        const {
          street_address_1,
          street_address_2,
          zip_code,
          pricing_override,
          has_recorded_time,
          location_contact_phone,
          location_contact_person,
          location_contact_email,
          ...cleanRow
        } = row;

        return {
          ...cleanRow,
          locationDetails,
          cost: costInfo,
          hasRecordedTime: !!has_recorded_time,
          pricingOverride: toAdminOverride(pricing_override)
        };
      })
    );

    res.json({
      success: true,
      data: {
        serviceRequests: serviceRequestsWithCosts,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          totalCount,
          totalPages: Math.ceil(totalCount / parseInt(limit))
        }
      }
    });

  } catch (error) {
    logger.error('Error fetching service requests:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch service requests',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * GET /api/admin/service-requests/closure-reasons
 * Get all available closure reasons
 */
router.get('/service-requests/closure-reasons', async (req, res) => {
  try {
    const pool = await getPool();

    const query = `
      SELECT
        id,
        reason_name AS reason,
        reason_description AS description,
        is_active
      FROM service_request_closure_reasons
      WHERE is_active = true
      ORDER BY reason_name
    `;

    const result = await pool.query(query);

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    logger.error('Error fetching closure reasons:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch closure reasons',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * Time-breakdown payload for one priced request (computeRequestPricing result).
 * Shared by GET .../time-breakdown and PUT .../pricing-override.
 */
export function buildTimeBreakdownData(pricing) {
  const { rate, isFirst: isFirstServiceRequest, entries, result: priced, override } = pricing;
  const baseRate = rate.baseRate;
  const pricingOverride = override || null;

  if (entries.length === 0) {
    return {
      isFirstServiceRequest,
      waivedMinutes: 0,
      waivedHours: 0,
      standardMinutes: 0,
      premiumMinutes: 0,
      emergencyMinutes: 0,
      standardBillableHours: 0,
      premiumBillableHours: 0,
      emergencyBillableHours: 0,
      totalMinutes: 0,
      totalBillableHours: 0,
      pricingOverride
    };
  }

  // Post-offer billed minutes per tier (the first hour covered by the offer is excluded)
  const billedMinutes = (name) =>
    priced.billedTiers.filter(t => t.tierName === name).reduce((sum, t) => sum + t.minutes, 0);
  const billedCost = (name) =>
    priced.billedTiers.filter(t => t.tierName === name).reduce((sum, t) => sum + t.cost, 0);
  const standardMinutes = billedMinutes('Standard');
  const premiumMinutes = billedMinutes('Premium');
  const emergencyMinutes = billedMinutes('Emergency');
  const totalBillableMinutes = priced.billedTiers.reduce((sum, t) => sum + t.minutes, 0);
  // Effective Standard-line rate (a flat later-hour override/offer rate, else base)
  const standardRate = priced.billedTiers.find(t => t.tierName === 'Standard')?.rate ?? baseRate;

  return {
    isFirstServiceRequest,
    waivedMinutes: priced.waivedMinutes,
    waivedHours: (priced.waivedMinutes / 60).toFixed(2),
    standardMinutes,
    premiumMinutes,
    emergencyMinutes,
    standardBillableHours: standardMinutes / 60,
    premiumBillableHours: premiumMinutes / 60,
    emergencyBillableHours: emergencyMinutes / 60,
    totalBillableMinutes,
    totalMinutes: priced.billableMinutes,
    totalBillableHours: totalBillableMinutes / 60,
    // Rates
    baseRate,
    standardRate,
    premiumRate: baseRate * 1.5,
    emergencyRate: baseRate * 2.0,
    // Costs (post-offer billed lines; the flat first-hour price is separate)
    standardCost: billedCost('Standard'),
    premiumCost: billedCost('Premium'),
    emergencyCost: billedCost('Emergency'),
    totalCost: priced.total,
    // New fields
    actualMinutes: priced.actualMinutes,
    billableMinutes: priced.billableMinutes,
    firstHourCharge: priced.firstHourCharge,
    listTotal: priced.listTotal,
    firstEngagement: priced.firstEngagement,
    override: priced.override,
    pricingOverride
  };
}

/**
 * GET /api/admin/service-requests/:id/time-breakdown
 * Time breakdown by rate tier (Standard/Premium/Emergency) priced by the single
 * engine (services/engagementPricing.js): Pacific tiers, minimum 1 hour,
 * 15-minute rounding, and the admin-editable first-engagement offer.
 */
router.get('/service-requests/:id/time-breakdown', async (req, res) => {
  try {
    const { id } = req.params;
    const pool = await getPool();

    const pricing = await computeRequestPricing((sql, params) => pool.query(sql, params), id);

    if (!pricing) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    res.json({ success: true, data: buildTimeBreakdownData(pricing) });

  } catch (error) {
    logger.error('Error calculating time breakdown:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to calculate time breakdown',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * GET /api/admin/service-requests/statuses
 * Get all available service request statuses
 */
router.get('/service-requests/statuses', async (req, res) => {
  try {
    const pool = await getPool();

    const query = `
      SELECT
        id,
        name,
        description,
        color_code,
        display_order as sort_order,
        is_final_status,
        requires_technician
      FROM service_request_statuses
      WHERE is_active = true
      ORDER BY display_order
    `;

    const result = await pool.query(query);

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    logger.error('Error fetching service request statuses:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch service request statuses',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * GET /api/admin/service-requests/filter-presets
 * Get all active filter presets
 */
router.get('/service-requests/filter-presets', async (req, res) => {
  try {
    const { filterType = 'status' } = req.query;
    const presets = await filterPresetService.getActivePresets(filterType);

    res.json({
      success: true,
      data: presets
    });

  } catch (error) {
    logger.error('Error fetching filter presets:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch filter presets',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * GET /api/admin/service-requests/technicians
 * Get all active technicians available for assignment
 */
router.get('/service-requests/technicians', async (req, res) => {
  try {
    const pool = await getPool();

    const query = `
      SELECT
        e.id,
        e.first_name,
        e.last_name,
        e.email,
        e.phone,
        CONCAT(e.first_name, ' ', e.last_name) as full_name,
        ws.status_name as working_status,
        ws.display_name as working_status_display,
        COUNT(DISTINCT sr.id) as active_requests
      FROM employees e
      LEFT JOIN employee_working_statuses ws ON e.working_status_id = ws.id
      LEFT JOIN service_request_assignments sra ON e.id = sra.technician_id AND sra.is_active = true
      LEFT JOIN service_requests sr ON sra.service_request_id = sr.id AND sr.soft_delete = false
      WHERE e.is_active = true
      GROUP BY e.id, e.first_name, e.last_name, e.email, e.phone, ws.status_name, ws.display_name
      ORDER BY e.first_name, e.last_name
    `;

    const result = await pool.query(query);

    res.json({
      success: true,
      data: result.rows
    });

  } catch (error) {
    logger.error('Error fetching technicians:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch technicians',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

/**
 * GET /api/admin/service-requests/:id/files
 * Get all files attached to a service request
 */
router.get('/service-requests/:id/files', async (req, res) => {
  try {
    const { id } = req.params;

    // Verify service request exists
    const serviceRequestQuery = `
      SELECT id FROM service_requests
      WHERE id = $1 AND soft_delete = false
    `;

    const pool = await getPool();
    const serviceRequestResult = await pool.query(serviceRequestQuery, [id]);

    if (serviceRequestResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Service request not found'
      });
    }

    // Get associated files with uploader information
    const filesQuery = `
      SELECT
        cf.id,
        cf.original_filename,
        cf.stored_filename,
        cf.file_size_bytes,
        cf.content_type,
        cf.file_description,
        cf.created_at AT TIME ZONE 'UTC' as created_at,
        cf.uploaded_by_user_id,
        cf.uploaded_by_employee_id,
        COALESCE(u.email, e.email) as uploaded_by_email,
        CASE
          WHEN u.id IS NOT NULL THEN 'client'
          WHEN e.id IS NOT NULL THEN 'employee'
          ELSE 'unknown'
        END as uploaded_by_type
      FROM t_client_files cf
      LEFT JOIN users u ON cf.uploaded_by_user_id = u.id
      LEFT JOIN employees e ON cf.uploaded_by_employee_id = e.id
      WHERE cf.service_request_id = $1 AND cf.soft_delete = false
      ORDER BY cf.created_at DESC
    `;

    const filesResult = await pool.query(filesQuery, [id]);

    res.json({
      success: true,
      data: {
        serviceRequestId: id,
        files: filesResult.rows.map(row => ({
          id: row.id,
          original_filename: row.original_filename,
          stored_filename: row.stored_filename,
          file_size_bytes: parseInt(row.file_size_bytes),
          content_type: row.content_type,
          description: row.file_description,
          created_at: row.created_at,
          uploaded_by_email: row.uploaded_by_email,
          uploaded_by_type: row.uploaded_by_type
        }))
      }
    });

  } catch (error) {
    logger.error('Error fetching service request files:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch files',
      error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
    });
  }
});

export default router;
