/**
 * Client self-service agent registration tokens.
 *
 * Lets a signed-in client mint a one-time agent registration token for THEIR OWN
 * business (business_id comes only from the session, never the request body).
 * Token consumption and per-business device limits are enforced at registration
 * (routes/agents/registration.js); this route also refuses to mint when the
 * business is already at its device limit.
 *
 * Mounted at /api/client/agent-registration in backend/server.js.
 * Requires migration 079 (created_by nullable + created_by_user_id).
 */
import express from 'express';
import crypto from 'crypto';
import { query } from '../../config/database.js';
import { authMiddleware, requireRole } from '../../middleware/authMiddleware.js';
import { logger } from '../../utils/logger.js';

const router = express.Router();
router.use(authMiddleware);

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const REUSE_MIN_REMAINING_MS = 2 * 60 * 60 * 1000;
const MAX_UNUSED_CLIENT_TOKENS_PER_BUSINESS = 5;

const requireClientBusiness = (req, res, next) => {
  if (!req.user?.business_id) {
    return res.status(403).json({ success: false, message: 'Client access only' });
  }
  next();
};
const clientGuards = [requireRole(['client']), requireClientBusiness];

async function getDeviceUsage(userId, businessId) {
  const allowedResult = await query(
    'SELECT devices_allowed FROM users WHERE id = $1 AND business_id = $2',
    [userId, businessId]
  );
  const countResult = await query(
    `SELECT COUNT(*) AS count FROM agent_devices
     WHERE business_id = $1 AND soft_delete = false AND is_active = true`,
    [businessId]
  );
  return {
    devicesAllowed: parseInt(allowedResult.rows[0]?.devices_allowed, 10) || 0,
    deviceCount: parseInt(countResult.rows[0]?.count, 10) || 0
  };
}

/** GET /api/client/agent-registration/status */
router.get('/status', ...clientGuards, async (req, res) => {
  try {
    const { devicesAllowed, deviceCount } = await getDeviceUsage(req.user.id, req.user.business_id);
    res.json({ success: true, data: { devicesAllowed, deviceCount } });
  } catch (error) {
    logger.error('Client agent status error for user', req.user?.id);
    res.status(500).json({ success: false, message: 'Failed to load agent status' });
  }
});

/** POST /api/client/agent-registration/tokens */
router.post('/tokens', ...clientGuards, async (req, res) => {
  const userId = req.user.id;
  const businessId = req.user.business_id;
  try {
    const { devicesAllowed, deviceCount } = await getDeviceUsage(userId, businessId);
    if (deviceCount >= devicesAllowed) {
      return res.status(403).json({
        success: false,
        code: 'DEVICE_LIMIT_REACHED',
        message: 'Your device limit has been reached.',
        devicesAllowed,
        deviceCount
      });
    }

    const reusable = await query(
      `SELECT token, expires_at FROM agent_registration_tokens
       WHERE created_by_user_id = $1 AND business_id = $2
         AND is_used = false AND expires_at > $3
       ORDER BY expires_at DESC LIMIT 1`,
      [userId, businessId, new Date(Date.now() + REUSE_MIN_REMAINING_MS)]
    );
    if (reusable.rows.length > 0) {
      return res.json({
        success: true,
        data: { token: reusable.rows[0].token, expiresAt: reusable.rows[0].expires_at, devicesAllowed, deviceCount }
      });
    }

    const capResult = await query(
      `SELECT COUNT(*) AS count FROM agent_registration_tokens
       WHERE business_id = $1 AND created_by_user_id IS NOT NULL
         AND is_used = false AND expires_at > NOW()`,
      [businessId]
    );
    if (parseInt(capResult.rows[0]?.count, 10) >= MAX_UNUSED_CLIENT_TOKENS_PER_BUSINESS) {
      return res.status(429).json({
        success: false,
        code: 'TOO_MANY_TOKENS',
        message: 'Too many outstanding registration tokens. Please try again later.'
      });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
    const inserted = await query(
      `INSERT INTO agent_registration_tokens (
         token, business_id, created_by, created_by_user_id, expires_at, notes
       ) VALUES ($1, $2, NULL, $3, $4, 'self-service (client dashboard)')
       RETURNING token, expires_at`,
      [token, businessId, userId, expiresAt]
    );

    res.json({
      success: true,
      data: { token: inserted.rows[0].token, expiresAt: inserted.rows[0].expires_at, devicesAllowed, deviceCount }
    });
  } catch (error) {
    logger.error('Client agent token creation failed for user', userId, 'business', businessId);
    res.status(500).json({ success: false, message: 'Failed to create registration token' });
  }
});

export default router;
