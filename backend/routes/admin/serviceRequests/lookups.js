import express from 'express';
import { logger } from '../../../utils/logger.js';
import { getPool } from '../../../config/database.js';
import { requirePermission } from '../../../middleware/permissionMiddleware.js';

const router = express.Router();
export const LOOKUPS_PERMISSION = 'view.service_requests.enable';

/** Handler factory (pool injectable for tests). Read-only urgency/priority option lists. */
export function makeLookupsHandler(getPoolFn) {
  return async (req, res) => {
    try {
      const pool = await getPoolFn();
      const [urgency, priority] = await Promise.all([
        pool.query(
          `SELECT id, name, description
             FROM urgency_levels
            WHERE COALESCE(is_active, true) = true
            ORDER BY minimum_lead_time_hours DESC, name ASC`
        ),
        pool.query(
          `SELECT id, name, description, color_code AS "colorCode"
             FROM priority_levels
            WHERE COALESCE(is_active, true) = true
            ORDER BY display_order ASC, name ASC`
        )
      ]);
      return res.json({
        success: true,
        data: { urgencyLevels: urgency.rows, priorityLevels: priority.rows }
      });
    } catch (error) {
      logger.error('Error loading service request lookups:', error);
      return res.status(500).json({ success: false, message: 'Failed to load service request options' });
    }
  };
}

/** GET /api/admin/service-request-lookups */
router.get(
  '/service-request-lookups',
  requirePermission(LOOKUPS_PERMISSION),
  makeLookupsHandler(getPool)
);

export default router;
