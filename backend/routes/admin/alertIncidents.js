import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import * as svc from '../../services/alertIncidentService.js';

const defaults = { getPool, svc };
const fail = (res, status, message, code, extra = {}) => res.status(status).json({ success: false, message, code, ...extra });
const qfn = async (gp) => { const pool = await gp(); return (text, params) => pool.query(text, params); };

export const buildHandlers = (deps = {}) => {
  const { getPool: gp, svc: s } = { ...defaults, ...deps };
  const wrap = (fn) => async (req, res) => {
    try { return await fn(req, res); } catch (error) {
      console.error('Admin alert incidents error:', error.message);
      return fail(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    }
  };
  const withId = (fn) => wrap(async (req, res) => {
    if (!s.isUuid(req.params.id)) return fail(res, 400, 'Invalid id', 'INVALID_ID');
    return fn(req, res, req.params.id);
  });
  return {
    list: wrap(async (req, res) => {
      const f = s.parseListFilters(req.query);
      if (!f.ok) return fail(res, 400, 'Invalid filters', 'INVALID_FILTERS', { errors: f.errors });
      return res.json({ success: true, data: await s.listIncidents(await qfn(gp), f.value) });
    }),
    get: withId(async (req, res, id) => {
      const data = await s.getIncident(await qfn(gp), id);
      return data ? res.json({ success: true, data }) : fail(res, 404, 'Incident not found', 'NOT_FOUND');
    }),
    acknowledge: withId(async (req, res, id) => {
      const ok = await s.acknowledgeIncident(await qfn(gp), id, req.user?.id);
      return ok ? res.json({ success: true }) : fail(res, 404, 'Incident not found or not open', 'NOT_FOUND');
    }),
    resolve: withId(async (req, res, id) => {
      let note = null;
      if (req.body?.note !== undefined && req.body.note !== null && req.body.note !== '') {
        const v = s.validateNote(req.body.note);
        if (!v.ok) return fail(res, 400, 'Invalid note', 'INVALID_NOTE', { errors: v.errors });
        note = v.note;
      }
      const ok = await s.resolveIncident(await qfn(gp), id, req.user?.id, note);
      return ok ? res.json({ success: true }) : fail(res, 404, 'Incident not found or already resolved', 'NOT_FOUND');
    }),
    assign: withId(async (req, res, id) => {
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      let assignee;
      if (b.to_me === true) assignee = req.user?.id;
      else if (b.assigned_employee_id === null) assignee = null;
      else if (s.isUuid(b.assigned_employee_id)) assignee = b.assigned_employee_id;
      else return fail(res, 400, 'assigned_employee_id must be a valid id or null', 'INVALID_ASSIGNEE');
      const out = await s.assignIncident(await qfn(gp), id, assignee, req.user?.id);
      if (out.ok) return res.json({ success: true });
      if (out.reason === 'assignee_not_found') return fail(res, 400, 'Assignee is not an employee', 'INVALID_ASSIGNEE');
      return fail(res, 404, 'Incident not found or already resolved', 'NOT_FOUND');
    }),
    addNote: withId(async (req, res, id) => {
      const out = await s.addNote(await qfn(gp), id, req.user?.id, req.body?.note);
      if (out.ok) return res.status(201).json({ success: true, data: out.note });
      if (out.reason === 'invalid_note') return fail(res, 400, 'Invalid note', 'INVALID_NOTE', { errors: out.errors });
      return fail(res, 404, 'Incident not found', 'NOT_FOUND');
    }),
    getSettings: wrap(async (req, res) => res.json({ success: true, data: await s.getSettings(await qfn(gp)) })),
    putSettings: wrap(async (req, res) => {
      const out = await s.saveSettings(await qfn(gp), req.body);
      if (!out.ok) return fail(res, 400, 'Invalid settings', 'INVALID_SETTINGS', { errors: out.errors });
      return res.json({ success: true, data: out.value });
    })
  };
};

// Literal paths (/settings) are registered before '/:id'.
export const ROUTE_TABLE = [
  ['get', '/settings', 'view.alert_incidents.enable', 'getSettings'],
  ['put', '/settings', 'manage.alert_incidents.enable', 'putSettings'],
  ['get', '/', 'view.alert_incidents.enable', 'list'],
  ['get', '/:id', 'view.alert_incidents.enable', 'get'],
  ['post', '/:id/acknowledge', 'manage.alert_incidents.enable', 'acknowledge'],
  ['post', '/:id/resolve', 'manage.alert_incidents.enable', 'resolve'],
  ['put', '/:id/assign', 'manage.alert_incidents.enable', 'assign'],
  ['post', '/:id/notes', 'manage.alert_incidents.enable', 'addNote']
];

const router = express.Router();
const handlers = buildHandlers();
for (const [method, path, permission, name] of ROUTE_TABLE) {
  router[method](path, authMiddleware, requirePermission(permission), handlers[name]);
}

export default router;
