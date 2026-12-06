import express from 'express';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { clientContextMiddleware, requireClientAccess } from '../../middleware/clientMiddleware.js';
import { sanitizeInputMiddleware } from '../../utils/inputValidation.js';
import { getPool } from '../../config/database.js';
import { generateRequestNumber } from '../../utils/requestNumberGenerator.js';
import { systemSettingsService } from '../../services/systemSettingsService.js';
import { timezoneService } from '../../utils/timezoneUtils.js';
import {
  computeCostEstimate,
  getBaseRateForBusiness,
  getFirstEngagementOffer,
  applyReferralToEstimate,
  getReferralOverrideForClient,
  isFirstEngagement,
  loadActiveTiers
} from '../../services/engagementPricing.js';

const router = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reference point for the first-engagement check of an estimate.
 * Without a serviceRequestId (new booking) the reference is "now". With one
 * (reschedule of an existing request) it must be a request owned by this
 * client AND business and not soft-deleted, so that request itself is not
 * counted as a prior engagement (same rule invoicing applies).
 * Returns {ref} or {status, message}.
 */
export async function resolveEstimateReference(q, rawServiceRequestId, user) {
  if (rawServiceRequestId === undefined || rawServiceRequestId === null || rawServiceRequestId === '') {
    return { ref: { createdAt: new Date() } };
  }
  if (typeof rawServiceRequestId !== 'string' || !UUID_RE.test(rawServiceRequestId)) {
    return { status: 400, message: 'serviceRequestId must be a UUID' };
  }
  const owned = await q(
    `SELECT id FROM service_requests
     WHERE id = $1 AND client_id = $2 AND business_id = $3 AND soft_delete = false`,
    [rawServiceRequestId, user.id, user.businessId]
  );
  if (owned.rows.length === 0) {
    return { status: 404, message: 'Service request not found' };
  }
  return { ref: { serviceRequestId: rawServiceRequestId } };
}

// Apply base middleware to all routes
router.use(authMiddleware);
router.use(sanitizeInputMiddleware);

/**
 * GET /api/client/scheduler-config
 * Get scheduler configuration settings
 */
router.get('/scheduler-config', clientContextMiddleware, requireClientAccess(['business', 'location']), async (req, res) => {
  try {
    const settings = await systemSettingsService.getSettings([
      'scheduler_buffer_before_hours',
      'scheduler_buffer_after_hours',
      'scheduler_default_slot_duration_hours',
      'scheduler_minimum_advance_hours'
    ]);

    const config = {
      bufferBeforeHours: parseInt(settings.scheduler_buffer_before_hours || '2'),
      bufferAfterHours: parseInt(settings.scheduler_buffer_after_hours || '1'),
      defaultSlotDurationHours: parseInt(settings.scheduler_default_slot_duration_hours || '2'),
      minimumAdvanceHours: parseInt(settings.scheduler_minimum_advance_hours || '1')
    };

    res.json({
      success: true,
      data: config
    });

  } catch (error) {
    console.error('❌ Error fetching scheduler config:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch scheduler configuration'
    });
  }
});

/**
 * GET /api/client/rate-tiers
 * Get service hour rate tiers for time slot coloring
 */
router.get('/rate-tiers', async (req, res) => {
  try {
    const pool = await getPool();

    const query = `
      SELECT
        id,
        tier_name,
        tier_level,
        day_of_week,
        time_start,
        time_end,
        rate_multiplier,
        color_code,
        description
      FROM service_hour_rate_tiers
      WHERE is_active = true
      ORDER BY day_of_week, tier_level DESC, time_start
    `;

    const result = await pool.query(query);

    const rateTiers = result.rows.map(row => ({
      id: row.id,
      tierName: row.tier_name,
      tierLevel: row.tier_level,
      dayOfWeek: row.day_of_week,
      timeStart: row.time_start,
      timeEnd: row.time_end,
      rateMultiplier: parseFloat(row.rate_multiplier),
      colorCode: row.color_code,
      description: row.description
    }));

    res.json({
      success: true,
      data: rateTiers
    });

  } catch (error) {
    console.error('❌ Error fetching rate tiers:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch rate tiers'
    });
  }
});

/**
 * GET /api/client/is-first-timer
 * Is this the client's first non-cancelled engagement, and what does the
 * first-engagement offer currently look like (single source of truth:
 * services/engagementPricing.js, same definition invoicing uses).
 */
router.get('/is-first-timer', clientContextMiddleware, requireClientAccess(['business', 'location']), async (req, res) => {
  try {
    const clientId = req.user.id;
    const pool = await getPool();
    const q = (sql, params) => pool.query(sql, params);

    const isFirstTimer = await isFirstEngagement(q, clientId, { createdAt: new Date() });
    const offer = await getFirstEngagementOffer(q);

    // Informational count of existing requests (legacy field)
    const result = await pool.query(`
      SELECT COUNT(*) as request_count
      FROM service_requests
      WHERE created_by_user_id = $1 AND (soft_delete = false OR soft_delete IS NULL)
    `, [clientId]);
    const requestCount = parseInt(result.rows[0].request_count);

    res.json({
      success: true,
      data: {
        isFirstTimer,
        requestCount,
        // Legacy flag: true only when the first hour is actually free
        firstHourComped: isFirstTimer && offer.enabled && offer.firstHourPrice === 0,
        firstEngagementOffer: offer
      }
    });

  } catch (error) {
    console.error('❌ Error checking first-timer status:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to check first-timer status'
    });
  }
});

/**
 * GET /api/client/scheduler/estimate?start=<ISO instant>&durationMinutes=<n>[&serviceRequestId=<uuid>]
 * Pre-booking cost estimate from the SAME engine as invoicing, so the
 * estimate equals the invoice for the same slot and duration.
 */
router.get('/scheduler/estimate', clientContextMiddleware, requireClientAccess(['business', 'location']), async (req, res) => {
  try {
    const start = new Date(String(req.query.start || ''));
    const durationMinutes = Number(req.query.durationMinutes);
    if (Number.isNaN(start.getTime())) {
      return res.status(400).json({ success: false, message: 'start must be an ISO date-time' });
    }
    if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 24 * 60) {
      return res.status(400).json({ success: false, message: 'durationMinutes must be an integer between 1 and 1440' });
    }

    const pool = await getPool();
    const q = (sql, params) => pool.query(sql, params);
    await timezoneService.init();
    const rate = await getBaseRateForBusiness(q, req.user.businessId);
    const tiers = await loadActiveTiers(q);
    const offer = await getFirstEngagementOffer(q);
    const reference = await resolveEstimateReference(q, req.query.serviceRequestId, req.user);
    if (!reference.ref) {
      return res.status(reference.status).json({ success: false, message: reference.message });
    }
    const first = await isFirstEngagement(q, req.user.id, reference.ref);
    // Read-only: shows the referral reward price (never claims it; invoicing consumes it).
    const referralOverride = await getReferralOverrideForClient(q, req.user.id, { isFirst: first, offer, hasStaffOverride: false });

    const { estimate, referralRewardApplied } = applyReferralToEstimate({
      startUtc: start,
      durationMinutes,
      tiers,
      baseRate: rate.baseRate,
      categoryName: rate.categoryName,
      isFirstEngagement: first,
      offer
    }, referralOverride);
    res.json({ success: true, data: { ...estimate, referralRewardApplied } });
  } catch (error) {
    console.error('❌ Error computing scheduler estimate:', error);
    res.status(500).json({ success: false, message: 'Failed to compute estimate' });
  }
});

/**
 * GET /api/client/resources
 * Get available resources (service locations) for scheduling
 */
router.get('/resources', clientContextMiddleware, requireClientAccess(['business', 'location']), async (req, res) => {
  try {
    const { date } = req.query;
    const businessId = req.user.businessId;

    const query = `
      SELECT
        sl.id,
        sl.location_name as name,
        sl.location_type as type,
        sl.notes as description,
        sl.is_active as isAvailable
      FROM service_locations sl
      WHERE sl.business_id = $1 AND sl.soft_delete = false AND sl.is_active = true
      ORDER BY sl.location_name
    `;

    const pool = await getPool();
    const result = await pool.query(query, [businessId]);

    const resources = result.rows.map(row => ({
      id: row.id,
      name: row.name,
      type: row.type || 'Service Location',
      description: row.description,
      isAvailable: row.isavailable
    }));

    res.json({
      success: true,
      data: resources
    });

  } catch (error) {
    console.error('❌ Error fetching resources:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch resources'
    });
  }
});

/**
 * GET /api/client/bookings
 * Get existing bookings for a specific date (SYSTEM-WIDE, not resource-specific)
 * Returns all service requests to enable proper 1-hour buffer enforcement
 */
router.get('/bookings', clientContextMiddleware, requireClientAccess(['business', 'location']), async (req, res) => {
  try {
    const { date } = req.query;
    const clientId = req.user.id; // authMiddleware sets req.user.id

    if (!date) {
      return res.status(400).json({
        success: false,
        message: 'Date parameter is required'
      });
    }

    // CRITICAL: Date parameter is in business timezone (e.g., "2025-10-07" means Oct 7 PDT)
    // But PDT day spans TWO UTC dates! (00:00 PDT = 07:00 UTC same day, 23:59 PDT = 06:59 UTC next day)
    // So we must query by UTC timestamp range, not date equality
    const startOfBusinessDay = timezoneService.businessTimeToUTC(date, '00:00:00');
    const endOfBusinessDay = timezoneService.businessTimeToUTC(date, '23:59:59');

    console.log(`📅 Fetching bookings for business day ${date} (UTC range: ${startOfBusinessDay.toISOString()} to ${endOfBusinessDay.toISOString()})`);

    // IMPORTANT: Query system-wide bookings (removed business_id filter)
    // This allows clients to see all appointments to avoid scheduling conflicts
    const query = `
      SELECT
        sr.id,
        sr.service_location_id as resourceId,
        sr.requested_datetime,
        sr.requested_duration_minutes,
        sr.scheduled_datetime,
        sr.scheduled_duration_minutes,
        u.first_name,
        u.last_name,
        st.name as serviceType,
        sr.client_id,
        CASE WHEN sr.client_id = $1 THEN true ELSE false END as isOwnBooking
      FROM service_requests sr
      LEFT JOIN users u ON sr.client_id = u.id
      LEFT JOIN service_types st ON sr.service_type_id = st.id
      WHERE sr.soft_delete = false
        AND sr.status_id NOT IN (
          SELECT id FROM service_request_statuses
          WHERE is_final_status = true
        )
        AND (
          -- Check if appointment's UTC timestamp falls within this business day's UTC range
          sr.requested_datetime >= $2::timestamptz
          AND sr.requested_datetime < $3::timestamptz
          OR
          sr.scheduled_datetime >= $2::timestamptz
          AND sr.scheduled_datetime < $3::timestamptz
        )
      ORDER BY
        COALESCE(sr.scheduled_datetime, sr.requested_datetime)
    `;

    const pool = await getPool();
    const result = await pool.query(query, [
      clientId,
      startOfBusinessDay.toISOString(),
      endOfBusinessDay.toISOString()
    ]);

    const bookings = result.rows.map(row => {
      // Use scheduled datetime if available, otherwise use requested datetime
      const useDatetime = row.scheduled_datetime || row.requested_datetime;
      const durationMinutes = row.scheduled_duration_minutes || row.requested_duration_minutes || 60; // Default to 60 minutes

      // Parse the timestamptz (already in UTC)
      const startDateTime = new Date(useDatetime);

      // Calculate end time by adding duration
      const endDateTime = new Date(startDateTime.getTime() + (durationMinutes * 60 * 1000));

      // Calculate 1-hour buffer zones for frontend display
      const BUFFER_HOURS = 1;
      const bufferStartTime = new Date(startDateTime.getTime() - (BUFFER_HOURS * 60 * 60 * 1000));
      const bufferEndTime = new Date(endDateTime.getTime() + (BUFFER_HOURS * 60 * 60 * 1000));

      return {
        id: row.id,
        resourceId: row.resourceid,
        startTime: startDateTime,     // Actual appointment start
        endTime: endDateTime,         // Actual appointment end
        bufferStartTime: bufferStartTime, // Buffer zone before appointment
        bufferEndTime: bufferEndTime,     // Buffer zone after appointment
        clientName: row.isownbooking ? 'You' : `${row.first_name || ''} ${row.last_name || ''}`.trim() || 'Client',
        serviceType: row.servicetype || 'Service Request',
        isOwnBooking: row.isownbooking
      };
    });

    res.json({
      success: true,
      data: bookings
    });

  } catch (error) {
    console.error('❌ Error fetching bookings:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch bookings'
    });
  }
});

/**
 * POST /api/client/schedule-appointment
 * Create a new appointment booking with strict 1-hour buffer rules
 */
router.post('/schedule-appointment', clientContextMiddleware, requireClientAccess(['business', 'location']), async (req, res) => {
  try {
    const {
      resourceId,
      startTime,
      endTime,
      serviceTypeId,
      description,
      urgencyLevelId,
      priorityLevelId
    } = req.body;

    const businessId = req.user.businessId;
    const clientId = req.user.id; // authMiddleware sets req.user.id

    if (!resourceId || !startTime || !endTime) {
      return res.status(400).json({
        success: false,
        message: 'Resource ID, start time, and end time are required',
        ruleViolation: 'missing_data'
      });
    }

    const startDateTime = new Date(startTime);
    const endDateTime = new Date(endTime);
    const now = new Date();

    // RULE 1: Must be at least 1 hour in the future
    const minimumStartTime = new Date(now.getTime() + (1 * 60 * 60 * 1000));
    if (startDateTime < minimumStartTime) {
      return res.status(400).json({
        success: false,
        message: 'Appointments must be scheduled at least 1 hour in the future',
        ruleViolation: 'rule_1_minimum_advance',
        minimumTime: minimumStartTime.toISOString()
      });
    }

    // RULE 11: Duration must be between 1-6 hours
    const durationHours = (endDateTime - startDateTime) / (1000 * 60 * 60);
    if (durationHours < 1) {
      return res.status(400).json({
        success: false,
        message: 'Appointment duration must be at least 1 hour',
        ruleViolation: 'rule_11_minimum_duration',
        requestedDuration: durationHours
      });
    }
    if (durationHours > 6) {
      return res.status(400).json({
        success: false,
        message: 'Appointment duration cannot exceed 6 hours',
        ruleViolation: 'rule_11_maximum_duration',
        requestedDuration: durationHours
      });
    }

    // Check for conflicts with existing bookings SYSTEM-WIDE
    // IMPORTANT: Removed business_id and resource filters for system-wide conflict detection
    const conflictQuery = `
      SELECT
        sr.id,
        sr.requested_datetime,
        sr.requested_duration_minutes,
        sr.scheduled_datetime,
        sr.scheduled_duration_minutes,
        sr.client_id,
        sr.service_location_id
      FROM service_requests sr
      WHERE sr.soft_delete = false
        AND sr.status_id NOT IN (
          SELECT id FROM service_request_statuses
          WHERE is_final_status = true
        )
        AND (
          -- Check if appointment overlaps with requested date range
          sr.requested_datetime::date = $1::date
          OR sr.scheduled_datetime::date = $1::date
        )
      ORDER BY
        COALESCE(sr.scheduled_datetime, sr.requested_datetime)
    `;

    const requestDate = startDateTime.toISOString().split('T')[0];
    const pool = await getPool();
    const conflictResult = await pool.query(conflictQuery, [requestDate]);

    // FIXED BUFFER: 1 hour before and after every appointment
    const BUFFER_HOURS = 1;

    // Check each existing booking for conflicts
    for (const booking of conflictResult.rows) {
      const existingDatetime = booking.scheduled_datetime || booking.requested_datetime;
      const existingDurationMinutes = booking.scheduled_duration_minutes || booking.requested_duration_minutes || 60;

      // Parse the timestamptz (already in UTC)
      const existingStart = new Date(existingDatetime);

      // Calculate end time by adding duration
      const existingEnd = new Date(existingStart.getTime() + (existingDurationMinutes * 60 * 1000));

      // RULE 8: Must not overlap any existing service request
      if (startDateTime < existingEnd && endDateTime > existingStart) {
        return res.status(409).json({
          success: false,
          message: `Cannot schedule: Your appointment overlaps with an existing service request (${existingStart.toLocaleTimeString()} - ${existingEnd.toLocaleTimeString()})`,
          ruleViolation: 'rule_8_overlap',
          conflictingAppointment: {
            start: existingStart.toISOString(),
            end: existingEnd.toISOString()
          }
        });
      }

      // RULE 7: Must not be more than 1 hour after any existing service request
      // This means: new start time must be at least 1 hour AFTER existing end time
      const oneHourAfterExisting = new Date(existingEnd.getTime() + (BUFFER_HOURS * 60 * 60 * 1000));
      if (startDateTime > existingEnd && startDateTime < oneHourAfterExisting) {
        return res.status(409).json({
          success: false,
          message: `Cannot schedule: Must wait at least 1 hour after existing appointment ending at ${existingEnd.toLocaleTimeString()}`,
          ruleViolation: 'rule_7_buffer_after',
          conflictingAppointment: {
            end: existingEnd.toISOString()
          },
          earliestAvailable: oneHourAfterExisting.toISOString()
        });
      }

      // RULE 9: Must end at least 1 hour before any other scheduled service request
      const oneHourBeforeExisting = new Date(existingStart.getTime() - (BUFFER_HOURS * 60 * 60 * 1000));
      if (endDateTime > oneHourBeforeExisting && endDateTime <= existingStart) {
        return res.status(409).json({
          success: false,
          message: `Cannot schedule: Must end at least 1 hour before existing appointment starting at ${existingStart.toLocaleTimeString()}`,
          ruleViolation: 'rule_9_buffer_before',
          conflictingAppointment: {
            start: existingStart.toISOString()
          },
          latestAvailable: oneHourBeforeExisting.toISOString()
        });
      }
    }

    // Get default status and priority/urgency if not provided
    const defaultsQuery = `
      SELECT
        (SELECT id FROM service_request_statuses WHERE name = 'Submitted' ORDER BY display_order ASC LIMIT 1) as status_id,
        (SELECT id FROM urgency_levels WHERE urgency_name = 'Normal' OR urgency_name = 'Medium' ORDER BY urgency_level ASC LIMIT 1) as urgency_id,
        (SELECT id FROM priority_levels WHERE priority_name = 'Normal' OR priority_name = 'Medium' ORDER BY priority_level ASC LIMIT 1) as priority_id
    `;

    const defaultsResult = await pool.query(defaultsQuery);
    const defaults = defaultsResult.rows[0];

    // Generate unique request number (SR-YYYY-NNNNN format)
    const requestNumber = await generateRequestNumber(pool);

    // Create the service request
    const insertQuery = `
      INSERT INTO service_requests (
        request_number,
        title,
        description,
        client_id,
        business_id,
        service_location_id,
        created_by_user_id,
        requested_datetime,
        requested_duration_minutes,
        urgency_level_id,
        priority_level_id,
        status_id,
        service_type_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
      ) RETURNING id, request_number, created_at
    `;

    const durationMinutes = Math.round((endDateTime - startDateTime) / (60 * 1000));

    const values = [
      requestNumber,
      'Scheduled Appointment',
      description || 'Appointment scheduled via time slot picker',
      clientId,
      businessId,
      resourceId,
      clientId,
      startDateTime.toISOString(), // Store as timestamptz
      durationMinutes,
      urgencyLevelId || defaults.urgency_id,
      priorityLevelId || defaults.priority_id,
      defaults.status_id,
      serviceTypeId
    ];

    const result = await pool.query(insertQuery, values);

    console.log(`📅 Appointment scheduled: ${requestNumber} for ${startDateTime.toLocaleString()}`);

    res.status(201).json({
      success: true,
      message: 'Appointment scheduled successfully',
      data: {
        id: result.rows[0].id,
        requestNumber: result.rows[0].request_number,
        startTime: startDateTime,
        endTime: endDateTime,
        createdAt: result.rows[0].created_at
      }
    });

  } catch (error) {
    console.error('❌ Error scheduling appointment:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to schedule appointment'
    });
  }
});

/**
 * POST /api/client/suggest-available-slot
 * Auto-suggest the first available time slot that fits all scheduling rules
 * Note: Only requires authentication, not business access (queries system-wide)
 */
router.post('/suggest-available-slot', async (req, res) => {
  try {
    const { date, durationHours, tierPreference } = req.body;

    console.log(`🔍 Auto-suggest request: date="${date}", durationHours=${durationHours}, tierPreference="${tierPreference}"`);

    if (!date) {
      return res.status(400).json({
        success: false,
        message: 'Date parameter is required'
      });
    }

    // Validate and normalize date format
    let normalizedDate;
    if (typeof date === 'string') {
      // Extract YYYY-MM-DD from various formats (YYYY-MM-DD, YYYY-MM-DDTHH:MM:SS, etc.)
      const match = date.match(/^(\d{4}-\d{2}-\d{2})/);
      if (match) {
        normalizedDate = match[1];
      } else {
        console.error(`❌ Invalid date format received: "${date}"`);
        return res.status(400).json({
          success: false,
          message: `Invalid date format: ${date}. Expected YYYY-MM-DD`
        });
      }
    } else {
      console.error(`❌ Date is not a string: ${typeof date}`);
      return res.status(400).json({
        success: false,
        message: 'Date must be a string in YYYY-MM-DD format'
      });
    }

    console.log(`📅 Normalized input date: "${normalizedDate}"`);

    const requestedDuration = durationHours || 1; // Default to 1 hour
    const tierPref = tierPreference || 'any'; // Default to 'any'

    // Validate duration
    if (requestedDuration < 1 || requestedDuration > 6) {
      return res.status(400).json({
        success: false,
        message: 'Duration must be between 1 and 6 hours'
      });
    }

    // Map tier preference to tier levels
    const tierLevelMap = {
      'standard': 1,
      'premium': 2,
      'emergency': 3,
      'any': null // No filtering
    };

    const preferredTierLevel = tierLevelMap[tierPref];

    const pool = await getPool();

    // Initialize timezone service
    await timezoneService.init();

    const now = new Date();
    const minimumStartTime = new Date(now.getTime() + (1 * 60 * 60 * 1000)); // 1 hour from now

    // Helper function to get blocked ranges for a specific date (in business timezone)
    const getBlockedRangesForDate = async (searchDate) => {
      // CRITICAL: searchDate is in business timezone (e.g., "2025-10-06" means Oct 6 PDT)
      // But a PDT day spans TWO UTC dates! (00:00 PDT = 07:00 UTC same day, 23:59 PDT = 06:59 UTC next day)
      // So we must query by UTC timestamp range, not date equality

      console.log(`🔍 getBlockedRangesForDate called with searchDate: "${searchDate}" (type: ${typeof searchDate})`);

      // Validate and normalize date string
      let normalizedDate;
      if (typeof searchDate === 'string' && searchDate.match(/^\d{4}-\d{2}-\d{2}/)) {
        normalizedDate = searchDate.split('T')[0]; // Extract YYYY-MM-DD if ISO string
      } else {
        console.error(`❌ Invalid date format: ${searchDate}`);
        throw new Error(`Invalid date format: ${searchDate}`);
      }

      console.log(`📅 Normalized date: "${normalizedDate}"`);

      const startOfBusinessDay = timezoneService.businessTimeToUTC(normalizedDate, '00:00:00');
      const endOfBusinessDay = timezoneService.businessTimeToUTC(normalizedDate, '23:59:59');

      // Create timestamp range query that catches appointments in this business day
      const query = `
        SELECT
          sr.requested_datetime,
          sr.requested_duration_minutes,
          sr.scheduled_datetime,
          sr.scheduled_duration_minutes
        FROM service_requests sr
        WHERE sr.soft_delete = false
          AND sr.status_id NOT IN (
            SELECT id FROM service_request_statuses
            WHERE is_final_status = true
          )
          AND (
            -- Check if appointment's UTC timestamp falls within this business day's UTC range
            sr.requested_datetime >= $1::timestamptz
            AND sr.requested_datetime < $2::timestamptz
            OR
            sr.scheduled_datetime >= $1::timestamptz
            AND sr.scheduled_datetime < $2::timestamptz
          )
        ORDER BY
          COALESCE(sr.scheduled_datetime, sr.requested_datetime)
      `;

      const result = await pool.query(query, [
        startOfBusinessDay.toISOString(),
        endOfBusinessDay.toISOString()
      ]);
      const blockedRanges = [];

      console.log(`🔍 Checking blocked ranges for business date ${searchDate} (UTC range: ${startOfBusinessDay.toISOString()} to ${endOfBusinessDay.toISOString()})`);
      console.log(`   Found ${result.rows.length} existing appointments`);

      for (const booking of result.rows) {
        const useDatetime = booking.scheduled_datetime || booking.requested_datetime;
        const durationMinutes = booking.scheduled_duration_minutes || booking.requested_duration_minutes || 60;

        // Parse the timestamptz (already in UTC)
        const start = new Date(useDatetime);

        // Calculate end time by adding duration
        const end = new Date(start.getTime() + (durationMinutes * 60 * 1000));

        // Validate dates before logging
        if (isNaN(start.getTime()) || isNaN(end.getTime())) {
          console.error(`❌ Invalid date created from booking:`, { useDatetime, durationMinutes });
          continue; // Skip invalid bookings
        }

        console.log(`   📅 Existing appointment: ${start.toISOString()} - ${end.toISOString()}`);

        // Only block the actual appointment time (not the buffer)
        // Buffers are allowed to overlap with other appointments' buffers
        blockedRanges.push({ start: start, end: end });
      }

      return blockedRanges;
    };

    // Helper function to search for slot on a specific date (in UTC)
    const searchDateForSlot = async (searchDateString, blockedRanges) => {
      // Business hours: 24/7 (all day, every day)
      // Convert to UTC for the search
      const startOfBusinessDay = timezoneService.businessTimeToUTC(searchDateString, '00:00:00');
      const endOfBusinessDay = timezoneService.businessTimeToUTC(searchDateString, '23:59:59');

      let trySlot = new Date(startOfBusinessDay);

      while (trySlot < endOfBusinessDay) {
        const slotEnd = new Date(trySlot.getTime() + (requestedDuration * 60 * 60 * 1000));

        // Check if slot end exceeds business hours
        if (slotEnd > endOfBusinessDay) {
          break;
        }

        // Check if slot is at least 1 hour in the future
        if (trySlot < minimumStartTime) {
          trySlot = new Date(trySlot.getTime() + (30 * 60 * 1000));
          continue;
        }

        // Check if this slot conflicts with any existing appointments
        // Must satisfy the same rules as schedule-appointment endpoint
        let hasConflict = false;
        const BUFFER_HOURS = 1;

        for (const blocked of blockedRanges) {
          // RULE 8: Must not overlap any existing service request
          if (trySlot < blocked.end && slotEnd > blocked.start) {
            console.log(`   ❌ RULE 8 violation: Slot ${trySlot.toISOString()} overlaps with ${blocked.start.toISOString()}-${blocked.end.toISOString()}`);
            hasConflict = true;
            break;
          }

          // RULE 7: Must start at least 1 hour AFTER existing appointment ends
          const oneHourAfterExisting = new Date(blocked.end.getTime() + (BUFFER_HOURS * 60 * 60 * 1000));
          if (trySlot >= blocked.end && trySlot < oneHourAfterExisting) {
            console.log(`   ❌ RULE 7 violation: Slot ${trySlot.toISOString()} must be ≥1hr after ${blocked.end.toISOString()} (needs ${oneHourAfterExisting.toISOString()})`);
            hasConflict = true;
            break;
          }

          // RULE 9: Must end at least 1 hour BEFORE existing appointment starts
          const oneHourBeforeExisting = new Date(blocked.start.getTime() - (BUFFER_HOURS * 60 * 60 * 1000));
          if (slotEnd > oneHourBeforeExisting && slotEnd <= blocked.start) {
            console.log(`   ❌ RULE 9 violation: Slot ends ${slotEnd.toISOString()}, must end ≥1hr before ${blocked.start.toISOString()} (needs ≤${oneHourBeforeExisting.toISOString()})`);
            hasConflict = true;
            break;
          }
        }

        if (!hasConflict) {
          // Get rate tier based on business timezone
          const rateTier = await timezoneService.getRateTierForUTC(trySlot);

          // Debug: Log tier detection for first 10 slots
          if (trySlot.getTime() - new Date(startOfBusinessDay).getTime() < 10 * 30 * 60 * 1000) {
            console.log(`🔍 Slot check: UTC ${trySlot.toISOString()} → Tier: ${rateTier?.tierName} (level ${rateTier?.tierLevel}), Looking for tier level: ${preferredTierLevel}`);
          }

          // Check if slot matches tier preference
          // Tier levels: 1=Standard (cheapest), 2=Premium, 3=Emergency (most expensive)
          // If user selected "any" tier (null), accept all slots
          // If user selected specific tier, ONLY accept exact matches
          const isMatch = preferredTierLevel === null ||
                         (rateTier && rateTier.tierLevel === preferredTierLevel);

          // If we found a matching slot, return it immediately
          if (isMatch) {
            const result = {
              startTime: trySlot.toISOString(),
              endTime: slotEnd.toISOString(),
              duration: requestedDuration,
              rateTier: rateTier ? {
                tierName: rateTier.tierName,
                rateMultiplier: rateTier.rateMultiplier
              } : null
            };

            // Debug logging to see what we're sending
            console.log('🎯 Auto-suggest found slot:', {
              startTimeUTC: result.startTime,
              endTimeUTC: result.endTime,
              tierName: rateTier?.tierName,
              searchDate: searchDateString
            });

            return result;
          }
        }

        // Move to next 30-minute slot
        trySlot = new Date(trySlot.getTime() + (30 * 60 * 1000));
      }

      // No matching slot found on this date
      return null;
    };

    // Parse starting date string
    const startDate = new Date(normalizedDate + 'T00:00:00');

    // Search forward up to 30 days
    const MAX_DAYS_TO_SEARCH = 30;
    let foundSlot = null;

    for (let dayOffset = 0; dayOffset < MAX_DAYS_TO_SEARCH; dayOffset++) {
      const currentSearchDate = new Date(startDate);
      currentSearchDate.setDate(startDate.getDate() + dayOffset);

      const dateString = currentSearchDate.toISOString().split('T')[0];
      const blockedRanges = await getBlockedRangesForDate(dateString);

      foundSlot = await searchDateForSlot(dateString, blockedRanges);

      if (foundSlot) {
        // Found a matching slot
        return res.json({
          success: true,
          data: foundSlot
        });
      }
    }

    // No available slots found within 30 days
    const tierMessage = preferredTierLevel !== null
      ? `No available ${tierPref} rate ${requestedDuration}-hour time slots found within the next 30 days.`
      : `No available ${requestedDuration}-hour time slots found within the next 30 days.`;

    res.status(404).json({
      success: false,
      message: `${tierMessage} Please try a different duration or rate preference.`
    });

  } catch (error) {
    console.error('❌ Error suggesting available slot:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to suggest available slot'
    });
  }
});

export default router;