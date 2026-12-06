import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { clientContextMiddleware } from '../../middleware/clientMiddleware.js';
import { getReferralSummary, getReferralSettings } from '../../services/referralService.js';

const authenticateClient = [authMiddleware, clientContextMiddleware];
const router = express.Router();

/**
 * GET /api/client/referrals/me
 * The signed-in client's own referral code + stats. Scoped strictly by the
 * authenticated user id; nothing from the request body/query/params is read.
 */
export const buildMeHandler = ({ getPool: gp = getPool, summary = getReferralSummary, settings = getReferralSettings } = {}) => async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, message: 'Authentication required', code: 'NOT_AUTHENTICATED' });
    const pool = await gp();
    const q = (text, params) => pool.query(text, params);
    // Program switched off: expose nothing and create no code, so the UI can hide the feature.
    const program = await settings(q);
    if (!program?.enabled) return res.json({ success: true, data: { enabled: false } });
    const data = await summary(q, userId);
    return res.json({ success: true, data: { enabled: true, ...data } });
  } catch (error) {
    console.error('Error loading referral summary:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load referral information' });
  }
};

router.get('/me', authenticateClient, buildMeHandler());

export default router;
