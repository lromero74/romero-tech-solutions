import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import * as referralService from '../../services/referralService.js';
import { reconcileOrphanedClaims } from '../../services/referralReconcile.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const REFERRAL_STATUSES = ['pending', 'paid_pending_hold', 'qualified', 'needs_review', 'rejected', 'reversed'];
const REASON_MIN = 3;
const REASON_MAX = 500;

const defaults = { getPool, svc: referralService, reconcile: reconcileOrphanedClaims };
const fail = (res, status, message, code, extra = {}) => res.status(status).json({ success: false, message, code, ...extra });
const qfn = async (gp) => { const pool = await gp(); return (text, params) => pool.query(text, params); };
const validReason = (r) => typeof r === 'string' && r.trim().length >= REASON_MIN && r.trim().length <= REASON_MAX;

export const clampPaging = (q = {}) => {
  const limit = Math.min(200, Math.max(1, Number.parseInt(q.limit, 10) || 50));
  const offset = Math.max(0, Number.parseInt(q.offset, 10) || 0);
  return { limit, offset };
};

export const buildHandlers = (deps = {}) => {
  const { getPool: gp, svc, reconcile } = { ...defaults, ...deps };
  const wrap = (fn) => async (req, res) => {
    try { return await fn(req, res); } catch (error) {
      console.error('Admin referrals error:', error.message);
      return fail(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    }
  };
  const idOr400 = (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !UUID_RE.test(id)) { fail(res, 400, 'Invalid id', 'INVALID_ID'); return null; }
    return id;
  };
  const outcome = (res, out, data = {}) => (out.ok
    ? res.json({ success: true, data: { ...data, ...out } })
    : fail(res, out.reason === 'not_found' ? 404 : 409, 'Action not applicable', String(out.reason || 'conflict').toUpperCase()));

  return {
    list: wrap(async (req, res) => {
      const status = req.query.status;
      if (status !== undefined && status !== '' && !(typeof status === 'string' && REFERRAL_STATUSES.includes(status))) {
        return fail(res, 400, 'Invalid status filter', 'INVALID_STATUS');
      }
      const { limit, offset } = clampPaging(req.query);
      const q = await qfn(gp);
      try { await reconcile(q); } catch (err) { console.error('Referral reward reconcile failed (ignored):', err.message); }
      const rows = await svc.listReferralsForAdmin(q, { status: status || undefined, limit, offset });
      return res.json({ success: true, data: rows, pagination: { limit, offset } });
    }),
    approve: wrap(async (req, res) => {
      const id = idOr400(req, res); if (!id) return;
      return outcome(res, await svc.approveReferral(await qfn(gp), id, { actorId: req.user.id, grant: true }));
    }),
    reject: wrap(async (req, res) => {
      const id = idOr400(req, res); if (!id) return;
      if (!validReason(req.body?.reason)) return fail(res, 400, `reason must be ${REASON_MIN}-${REASON_MAX} characters`, 'INVALID_REASON');
      return outcome(res, await svc.rejectReferral(await qfn(gp), id, { actorId: req.user.id, reason: req.body.reason }));
    }),
    voidReward: wrap(async (req, res) => {
      const id = idOr400(req, res); if (!id) return;
      if (!validReason(req.body?.reason)) return fail(res, 400, `reason must be ${REASON_MIN}-${REASON_MAX} characters`, 'INVALID_REASON');
      return outcome(res, await svc.voidReward(await qfn(gp), id, { actorId: req.user.id, reason: req.body.reason }));
    }),
    getSettings: wrap(async (req, res) => res.json({ success: true, data: await svc.getReferralSettings(await qfn(gp)) })),
    putSettings: wrap(async (req, res) => {
      const v = svc.validateReferralSettingsInput(req.body);
      if (!v.ok) return fail(res, 400, 'Invalid referral settings', 'INVALID_SETTINGS', { errors: v.errors });
      const out = await svc.saveReferralSettings(await qfn(gp), v.settings);
      if (!out.ok) return fail(res, 400, 'Invalid referral settings', 'INVALID_SETTINGS', { errors: out.errors });
      return res.json({ success: true, data: out.value });
    })
  };
};

// Route table (method, path, permission, handler name) drives the router and is pinned by tests.
// Literal paths are declared before '/:id/...' so 'settings' / 'rewards' never match :id.
export const ROUTE_TABLE = [
  ['get', '/', 'view.referrals.enable', 'list'],
  ['get', '/settings', 'view.referrals.enable', 'getSettings'],
  ['put', '/settings', 'manage.referrals.enable', 'putSettings'],
  ['post', '/rewards/:id/void', 'manage.referrals.enable', 'voidReward'],
  ['post', '/:id/approve', 'manage.referrals.enable', 'approve'],
  ['post', '/:id/reject', 'manage.referrals.enable', 'reject']
];

const router = express.Router();
const handlers = buildHandlers();
for (const [method, path, permission, name] of ROUTE_TABLE) {
  router[method](path, authMiddleware, requirePermission(permission), handlers[name]);
}

export default router;
