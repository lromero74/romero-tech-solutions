import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import * as svc from '../../services/maintenanceWindowService.js';

const defaults = { getPool, svc };
const fail = (res, status, message, code, extra = {}) => res.status(status).json({ success: false, message, code, ...extra });
const qfn = async (gp) => { const pool = await gp(); return (text, params) => pool.query(text, params); };

export const buildHandlers = (deps = {}) => {
  const { getPool: gp, svc: s } = { ...defaults, ...deps };
  const wrap = (fn) => async (req, res) => {
    try { return await fn(req, res); } catch (error) {
      console.error('Admin maintenance windows error:', error.message);
      return fail(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    }
  };
  return {
    list: wrap(async (req, res) => {
      const device = req.query.agent_device_id;
      if (!s.isUuid(device)) return fail(res, 400, 'agent_device_id must be a valid id', 'INVALID_DEVICE');
      return res.json({ success: true, data: await s.listWindowsForDevice(await qfn(gp), device) });
    }),
    create: wrap(async (req, res) => {
      const v = s.validateWindowInput(req.body);
      if (!v.ok) return fail(res, 400, 'Invalid maintenance window', 'INVALID_WINDOW', { errors: v.errors });
      const out = await s.createWindow(await qfn(gp), v.value, req.user?.id);
      if (!out.ok) return fail(res, 404, 'Device not found', 'DEVICE_NOT_FOUND');
      return res.status(201).json({ success: true, data: out.window });
    }),
    cancel: wrap(async (req, res) => {
      const id = req.params.id;
      if (!s.isUuid(id)) return fail(res, 400, 'Invalid id', 'INVALID_ID');
      const ok = await s.cancelWindow(await qfn(gp), id);
      return ok ? res.json({ success: true }) : fail(res, 404, 'Window not found or already cancelled', 'NOT_FOUND');
    })
  };
};

export const ROUTE_TABLE = [
  ['get', '/', 'view.maintenance_windows.enable', 'list'],
  ['post', '/', 'manage.maintenance_windows.enable', 'create'],
  ['post', '/:id/cancel', 'manage.maintenance_windows.enable', 'cancel']
];

const router = express.Router();
const handlers = buildHandlers();
for (const [method, path, permission, name] of ROUTE_TABLE) {
  router[method](path, authMiddleware, requirePermission(permission), handlers[name]);
}

export default router;
