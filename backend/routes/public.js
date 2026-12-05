import express from 'express';
import { query } from '../config/database.js';
import { getBaseRateForBusiness, getFirstEngagementOffer } from '../services/engagementPricing.js';

const router = express.Router();

// Public service area validation endpoint (no auth required)
// This allows validation during business creation before full authentication
router.post('/service-areas/validate', async (req, res) => {
  try {
    console.log('🌍 Public service area validation endpoint called with body:', req.body);
    const { city, state, zipCode, country } = req.body;

    console.log('🔍 Validating address:', { city, state, zipCode, country });

    // Only service USA currently
    if (country && country.toUpperCase() !== 'USA') {
      return res.json({
        isValid: false,
        reason: 'We currently only provide services within the United States.',
        suggestedAreas: []
      });
    }

    // Normalize inputs
    const normalizedCity = city?.trim().toLowerCase();
    const normalizedState = state?.trim().toUpperCase();
    const normalizedZip = zipCode?.trim();

    console.log('🔍 Normalized inputs:', { normalizedCity, normalizedState, normalizedZip });

    if (!normalizedCity || !normalizedState || !normalizedZip) {
      console.log('❌ Missing required fields for validation');
      return res.status(400).json({
        message: 'City, state, and ZIP code are required for validation'
      });
    }

    // Check service areas
    const queryText = `
      SELECT
        location_type,
        location_name,
        state_code
      FROM v_we_serve_locations
      WHERE is_active = true
        AND (
          (location_type = 'zipcode' AND location_name = $1)
          OR
          (location_type = 'city' AND LOWER(location_name) = $2 AND state_code = $3)
        )
    `;

    console.log('🔍 Running query with params:', [normalizedZip, normalizedCity, normalizedState]);
    const result = await query(queryText, [normalizedZip, normalizedCity, normalizedState]);
    console.log('🔍 Query result:', { rowCount: result.rows.length, rows: result.rows });

    if (result.rows.length > 0) {
      console.log('✅ Address is within service area - returning isValid: true');
      return res.json({ isValid: true });
    }

    // Get suggested areas for this state
    const suggestionsQuery = `
      SELECT DISTINCT
        location_name,
        state_code,
        location_type
      FROM v_we_serve_locations
      WHERE is_active = true
        AND state_code = $1
        AND location_type = 'city'
      ORDER BY location_name
      LIMIT 5
    `;

    const suggestions = await query(suggestionsQuery, [normalizedState]);
    const suggestedAreas = suggestions.rows.map(row => `${row.location_name}, ${row.state_code}`);

    // If no areas in this state, show any areas we service
    if (suggestedAreas.length === 0) {
      const statesQuery = `
        SELECT DISTINCT state_code
        FROM v_we_serve_locations
        WHERE is_active = true
        ORDER BY state_code
        LIMIT 5
      `;
      const states = await query(statesQuery);
      suggestedAreas.push(...states.rows.map(row => `Areas in ${row.state_code}`));
    }

    console.log('❌ Address is outside service area - returning isValid: false');
    console.log('🔍 Suggested areas:', suggestedAreas);
    res.json({
      isValid: false,
      reason: `We don't currently service ${city}, ${state} ${zipCode}. Please select a location within our service area or contact us to discuss expanding services to your area.`,
      suggestedAreas
    });

  } catch (error) {
    console.error('❌ Error validating service area:', error);
    res.status(500).json({
      message: 'Failed to validate service area',
      error: error.message
    });
  }
});

// Public endpoint to get base hourly rate (no auth required)
// Needed for clients to see pricing in scheduler
// Now supports business-specific rates via rate categories
router.get('/base-hourly-rate', async (req, res) => {
  try {
    const { businessId } = req.query;

    // Business-specific rate from its rate category, else the DEFAULT category.
    // Throws (-> 500) if no default category exists: never a hard-coded rate.
    const { baseRate, categoryName, source } = await getBaseRateForBusiness(query, businessId || null);

    return res.json({
      success: true,
      data: {
        baseHourlyRate: baseRate,
        rateCategoryName: categoryName,
        source
      }
    });

  } catch (error) {
    console.error('Get base hourly rate error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get base hourly rate',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Public endpoint to get comprehensive pricing information (no auth required)
// Needed for pricing page
router.get('/pricing', async (req, res) => {
  try {
    // Get hourly rate categories
    const categoriesResult = await query(`
      SELECT
        id,
        category_name,
        base_hourly_rate,
        description,
        is_default,
        display_order
      FROM hourly_rate_categories
      WHERE is_active = true
        AND (is_default = true OR category_name = 'Non-Profit')
      ORDER BY display_order, category_name
    `);

    // Get rate tiers (Standard, Premium, Emergency)
    const tiersResult = await query(`
      SELECT DISTINCT
        tier_name,
        tier_level,
        rate_multiplier,
        color_code,
        description
      FROM service_hour_rate_tiers
      WHERE is_active = true
      ORDER BY tier_level
    `);

    // Get aggregated schedule - but preserve separate ranges within a day
    const scheduleResult = await query(`
      WITH consecutive_ranges AS (
        SELECT
          tier_name,
          tier_level,
          day_of_week,
          time_start,
          time_end,
          rate_multiplier,
          time_start - LAG(time_end) OVER (PARTITION BY tier_name, day_of_week ORDER BY time_start) as gap
        FROM service_hour_rate_tiers
        WHERE is_active = true
      ),
      range_groups AS (
        SELECT
          *,
          SUM(CASE WHEN gap > interval '1 hour' OR gap IS NULL THEN 1 ELSE 0 END)
            OVER (PARTITION BY tier_name, day_of_week ORDER BY time_start) as range_id
        FROM consecutive_ranges
      )
      SELECT
        tier_name,
        tier_level,
        day_of_week,
        MIN(time_start) as time_start,
        MAX(time_end) as time_end,
        rate_multiplier
      FROM range_groups
      GROUP BY tier_name, tier_level, day_of_week, range_id, rate_multiplier
      ORDER BY tier_level, day_of_week, time_start
    `);

    const offer = await getFirstEngagementOffer(query);

    res.json({
      success: true,
      data: {
        categories: categoriesResult.rows.map(cat => ({
          id: cat.id,
          name: cat.category_name,
          baseRate: parseFloat(cat.base_hourly_rate),
          description: cat.description,
          isDefault: cat.is_default,
          displayOrder: cat.display_order
        })),
        tiers: tiersResult.rows.map(tier => ({
          name: tier.tier_name,
          level: tier.tier_level,
          multiplier: parseFloat(tier.rate_multiplier),
          colorCode: tier.color_code,
          description: tier.description
        })),
        schedule: scheduleResult.rows.map(slot => ({
          tierName: slot.tier_name,
          tierLevel: slot.tier_level,
          dayOfWeek: slot.day_of_week,
          timeStart: slot.time_start,
          timeEnd: slot.time_end,
          multiplier: parseFloat(slot.rate_multiplier)
        })),
        policies: {
          minimumHours: 1,
          roundingMinutes: 15,
          // Kept for compatibility: true only when the first hour is free.
          newClientFirstHourFree: offer.enabled && offer.firstHourPrice === 0,
          firstEngagementOffer: {
            enabled: offer.enabled,
            firstHourPrice: offer.firstHourPrice,
            laterHoursAtBaseRate: offer.laterHoursAtBaseRate
          }
        }
      }
    });

  } catch (error) {
    console.error('Get pricing error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get pricing information',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

export default router;
