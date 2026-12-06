/**
 * Admin fleet reports (staff). Mounted at /api/admin/fleet-reports.
 * RBAC: view.fleet_reports.enable on every route (migration 093).
 *   GET /             -> fleet report, all businesses, optional ?businessId=<uuid>&days=1..90
 *   GET /export.csv   -> same data as CSV (formula-injection guarded)
 */
import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import { getFleetReport, buildFleetCsv, clampDays } from '../../services/fleetReportService.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const defaults = { getPool, report: getFleetReport };
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, code });

export const buildHandlers = (deps = {}) => {
  const { getPool: gp, report } = { ...defaults, ...deps };
  const load = async (req, res) => {
    const raw = req.query?.businessId;
    let businessId = null;
    if (raw !== undefined && raw !== '') {
      if (typeof raw !== 'string' || !UUID_RE.test(raw)) { fail(res, 400, 'Invalid businessId', 'INVALID_BUSINESS_ID'); return null; }
      businessId = raw;
    }
    const pool = await gp();
    return report((text, params) => pool.query(text, params), { businessId, days: clampDays(req.query?.days) });
  };
  const wrap = (fn) => async (req, res) => {
    try { return await fn(req, res); } catch (error) {
      console.error('Admin fleet reports error:', error.message);
      return fail(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    }
  };
  return {
    list: wrap(async (req, res) => {
      const data = await load(req, res);
      if (data) res.json({ success: true, data });
    }),
    exportCsv: wrap(async (req, res) => {
      const data = await load(req, res);
      if (!data) return;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="fleet-report.csv"');
      res.send(buildFleetCsv(data));
    })
  };
};

export const ROUTE_TABLE = [
  ['get', '/', 'view.fleet_reports.enable', 'list'],
  ['get', '/export.csv', 'view.fleet_reports.enable', 'exportCsv']
];

const router = express.Router();
const handlers = buildHandlers();
for (const [method, path, permission, name] of ROUTE_TABLE) {
  router[method](path, authMiddleware, requirePermission(permission), handlers[name]);
}

export default router;
