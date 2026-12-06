import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import * as svc from '../../services/alertRuleSettings.js';

// On/off switches for the automatic backup-issue and certificate-expiry alerts, plus the statistical-alerting switch + sigma thresholds.
const defaults = { getPool, svc };
const fail = (res, status, message, code, extra = {}) => res.status(status).json({ success: false, message, code, ...extra });
const qfn = async (gp) => { const pool = await gp(); return (text, params) => pool.query(text, params); };

export const buildHandlers = (deps = {}) => {
  const { getPool: gp, svc: s } = { ...defaults, ...deps };
  const wrap = (fn) => async (req, res) => {
    try { return await fn(req, res); } catch (error) {
      console.error('Admin alert rules error:', error.message);
      return fail(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    }
  };
  return {
    // Uncached read (staff screen must show the stored truth); fail-open lives on the alert hot path only.
    getSettings: wrap(async (req, res) => res.json({ success: true, data: await s.readSettings(await qfn(gp)) })),
    putSettings: wrap(async (req, res) => {
      const out = await s.saveSettings(await qfn(gp), req.body);
      if (!out.ok) return fail(res, 400, 'Invalid settings', 'INVALID_SETTINGS', { errors: out.errors });
      return res.json({ success: true, data: out.value });
    }),
    getStatSettings: wrap(async (req, res) => res.json({ success: true, data: await s.readStatSettings(await qfn(gp)) })),
    putStatSettings: wrap(async (req, res) => {
      const out = await s.saveStatSettings(await qfn(gp), req.body);
      if (!out.ok) return fail(res, 400, 'Invalid settings', 'INVALID_SETTINGS', { errors: out.errors });
      return res.json({ success: true, data: out.value });
    }),
    getEscalationSettings: wrap(async (req, res) => res.json({ success: true, data: await s.readEscalationSettings(await qfn(gp)) })),
    putEscalationSettings: wrap(async (req, res) => {
      const out = await s.saveEscalationSettings(await qfn(gp), req.body);
      if (!out.ok) return fail(res, 400, 'Invalid settings', 'INVALID_SETTINGS', { errors: out.errors });
      return res.json({ success: true, data: out.value });
    })
  };
};

// Reading uses the alert-incidents view permission (same panel); changing needs manage.alert_rules.enable.
export const ROUTE_TABLE = [
  ['get', '/settings', 'view.alert_incidents.enable', 'getSettings'],
  ['put', '/settings', 'manage.alert_rules.enable', 'putSettings'],
  ['get', '/statistical', 'view.alert_incidents.enable', 'getStatSettings'],
  ['put', '/statistical', 'manage.alert_rules.enable', 'putStatSettings'],
  ['get', '/escalation', 'view.alert_incidents.enable', 'getEscalationSettings'],
  ['put', '/escalation', 'manage.alert_rules.enable', 'putEscalationSettings']
];

const router = express.Router();
const handlers = buildHandlers();
for (const [method, path, permission, name] of ROUTE_TABLE) {
  router[method](path, authMiddleware, requirePermission(permission), handlers[name]);
}

export default router;
