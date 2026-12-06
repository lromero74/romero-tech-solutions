/**
 * Client monthly health report (read-only). Mounted at /api/client/fleet-reports/monthly.
 *
 * TENANT ISOLATION: the business comes ONLY from req.user.businessId (clientContextMiddleware loads it from the
 * users table for the authenticated user). Nothing in req.query / req.params / req.body is read.
 * Returns the report for the most recent CLOSED Pacific calendar month, built on demand from live data.
 */
import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { clientContextMiddleware } from '../../middleware/clientMiddleware.js';
import { loadMonthlyReport, previousMonthPeriod } from '../../services/monthlyReportService.js';

const authenticateClient = [authMiddleware, clientContextMiddleware];
const router = express.Router();

export const buildMonthlyHandler = ({ getPool: gp = getPool, load = loadMonthlyReport, now = () => new Date() } = {}) => async (req, res) => {
  try {
    const businessId = req.user?.businessId;
    if (!businessId) return res.status(403).json({ success: false, message: 'Client access only', code: 'CLIENT_ONLY' });
    const pool = await gp();
    const at = now();
    const report = await load((text, params) => pool.query(text, params), businessId, previousMonthPeriod(at), { now: at });
    return res.json({ success: true, data: report });
  } catch (error) {
    console.error('Error loading client monthly report:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load monthly report' });
  }
};

router.get('/', authenticateClient, buildMonthlyHandler());

export default router;
