/**
 * Client "My devices" fleet report. Mounted at /api/client/fleet-reports.
 *
 * TENANT ISOLATION: the business is taken ONLY from req.user.businessId, which
 * clientContextMiddleware loads from the users table for the authenticated user.
 * Nothing in req.query / req.params / req.body is read. Response is a whitelisted
 * client-safe projection (toClientView).
 */
import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { clientContextMiddleware } from '../../middleware/clientMiddleware.js';
import { getFleetReport, toClientView, DEFAULT_PERIOD_DAYS } from '../../services/fleetReportService.js';

const authenticateClient = [authMiddleware, clientContextMiddleware];
const router = express.Router();

export const buildMyFleetHandler = ({ getPool: gp = getPool, report = getFleetReport } = {}) => async (req, res) => {
  try {
    const businessId = req.user?.businessId;
    if (!businessId) return res.status(403).json({ success: false, message: 'Client access only', code: 'CLIENT_ONLY' });
    const pool = await gp();
    const data = await report((text, params) => pool.query(text, params), { businessId, days: DEFAULT_PERIOD_DAYS });
    return res.json({ success: true, data: toClientView(data) });
  } catch (error) {
    console.error('Error loading client fleet report:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load device report' });
  }
};

router.get('/', authenticateClient, buildMyFleetHandler());

export default router;
