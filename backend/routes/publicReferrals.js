import express from 'express';
import rateLimit from 'express-rate-limit';
import { getPool } from '../config/database.js';
import { referralCodeExists } from '../services/referralService.js';

const isDevelopment = process.env.NODE_ENV === 'development';
const MAX_CODE_INPUT = 64;

// Code-guessing guard: strict per-IP cap (mirrors the pay-link limiters).
export const referralValidateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDevelopment ? 500 : 30,
  message: { success: false, message: 'Too many requests, please try again later.', code: 'REFERRAL_RATE_LIMIT_EXCEEDED' },
  standardHeaders: true,
  legacyHeaders: false
});

const router = express.Router();

/**
 * POST /api/public/referrals/validate  body {code}
 * Always {success:true,data:{valid}} for a well-formed request: a hit and a
 * miss are indistinguishable except for the boolean; owner info never leaves.
 */
export const buildValidateHandler = ({ getPool: gp = getPool, exists = referralCodeExists } = {}) => async (req, res) => {
  const body = req.body;
  const code = body && typeof body === 'object' && !Array.isArray(body) ? body.code : undefined;
  if (!req.is('application/json') || typeof code !== 'string' || code.length > MAX_CODE_INPUT) {
    return res.status(400).json({ success: false, message: 'Invalid request', code: 'INVALID_REQUEST' });
  }
  try {
    const pool = await gp();
    const valid = await exists((text, params) => pool.query(text, params), code);
    return res.json({ success: true, data: { valid: valid === true } });
  } catch (error) {
    console.error('Referral code validation error:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to validate code right now' });
  }
};

router.post('/validate', referralValidateLimiter, buildValidateHandler());

export default router;
