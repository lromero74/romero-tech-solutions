import express from 'express';
import { logger } from '../../../utils/logger.js';
import { getPool } from '../../../config/database.js';
import { requirePermission } from '../../../middleware/permissionMiddleware.js';
import {
  computeRequestPricing,
  validatePricingOverrideInput,
  normalizeStoredOverride
} from '../../../services/engagementPricing.js';
import { buildTimeBreakdownData } from './queries.js';

const router = express.Router();
export const PRICING_OVERRIDE_PERMISSION = 'override.service_request_pricing.enable';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const actingEmployee = (req) => ({
  id: req.user?.id || req.user?.employeeId || req.session?.userId || null,
  name: `${req.user?.firstName || ''} ${req.user?.lastName || ''}`.trim() || req.user?.email || 'Employee'
});

/**
 * Handler factory (pool injectable for tests).
 * Sets or clears the pricing override of ONE request and appends to its audit history.
 * Invoices are immutable snapshots, so a request that already has an invoice is refused (409).
 */
export function makePricingOverrideHandler(getPoolFn) {
  return async (req, res) => {
    const { id } = req.params;
    if (!UUID_RE.test(id)) {
      return res.status(400).json({ success: false, message: 'Invalid service request id' });
    }
    const v = validatePricingOverrideInput(req.body);
    if (!v.ok) {
      return res.status(400).json({ success: false, message: v.errors.join('; '), errors: v.errors });
    }
    const who = actingEmployee(req);
    let client;
    try {
      const pool = await getPoolFn();
      client = await pool.connect();
      await client.query('BEGIN');
      const cur = await client.query(
        'SELECT pricing_override FROM service_requests WHERE id = $1 AND soft_delete = false FOR UPDATE',
        [id]
      );
      if (cur.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Service request not found' });
      }
      const inv = await client.query('SELECT 1 FROM invoices WHERE service_request_id = $1 LIMIT 1', [id]);
      if (inv.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, message: 'An invoice already exists for this request; pricing can no longer be overridden' });
      }
      const old = normalizeStoredOverride(cur.rows[0].pricing_override);
      const at = new Date().toISOString();
      let next = null;
      if (!v.clear) {
        next = {
          firstHourPrice: v.value.firstHourPrice,
          laterHourRate: v.value.laterHourRate,
          reason: v.value.reason,
          setByEmployeeId: who.id,
          setByName: who.name,
          setAt: at
        };
      }
      if (v.clear && !old) {
        await client.query('ROLLBACK');
      } else {
        const entry = {
          action: v.clear ? 'clear' : 'set',
          at,
          byEmployeeId: who.id,
          byName: who.name,
          old,
          new: next,
          reason: v.clear ? null : v.value.reason
        };
        await client.query(
          `UPDATE service_requests
              SET pricing_override = $2::jsonb,
                  pricing_override_history = COALESCE(pricing_override_history, '[]'::jsonb) || $3::jsonb
            WHERE id = $1`,
          [id, next ? JSON.stringify(next) : null, JSON.stringify([entry])]
        );
        await client.query('COMMIT');
      }
      client.release();
      client = null;

      const pool2 = await getPoolFn();
      const pricing = await computeRequestPricing((sql, params) => pool2.query(sql, params), id);
      return res.json({ success: true, data: buildTimeBreakdownData(pricing) });
    } catch (error) {
      if (client) {
        try { await client.query('ROLLBACK'); } catch { /* connection already unusable */ }
      }
      logger.error('Error setting pricing override:', error);
      return res.status(500).json({ success: false, message: 'Failed to update pricing override' });
    } finally {
      if (client) client.release();
    }
  };
}

/**
 * PUT /api/admin/service-requests/:id/pricing-override
 * Body: {firstHourPrice: number|null, laterHourRate: number|null, reason: string} or {clear: true}
 */
router.put(
  '/service-requests/:id/pricing-override',
  requirePermission(PRICING_OVERRIDE_PERMISSION),
  makePricingOverrideHandler(getPool)
);

export default router;
