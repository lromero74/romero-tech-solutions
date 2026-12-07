import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import { logger } from '../../utils/logger.js';
import { reevaluateDeviceCertResult } from '../../services/certIgnoreService.js';

// Per-device "ignore this certificate" list for the certificate_expiry health check.
// Mounted at /api/admin/agents/:agentId/cert-ignores. All routes need manage.alert_rules.enable.
const defaults = { getPool, reevaluate: reevaluateDeviceCertResult };
const MAX_LEN = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, code });
const qfn = async (gp) => { const pool = await gp(); return (text, params) => pool.query(text, params); };

const cleanStr = (v, { required }) => {
  if (v === undefined || v === null || v === '') return required ? null : '';
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (t.length > MAX_LEN || (required && !t)) return null;
  return t;
};

/** Validates body for POST. Returns { ok, value } or { ok: false, errors }. */
export function validateIgnoreBody(body) {
  const b = body && typeof body === 'object' ? body : {};
  const serial = cleanStr(b.serial_number, { required: true });
  const subject = cleanStr(b.subject, { required: true });
  const reason = cleanStr(b.reason, { required: false });
  const errors = [];
  if (serial === null) errors.push('serial_number must be a non-empty string of at most 500 characters');
  if (subject === null) errors.push('subject must be a non-empty string of at most 500 characters');
  if (reason === null) errors.push('reason must be a string of at most 500 characters');
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { serial_number: serial, subject, reason: reason || null } };
}

export const buildHandlers = (deps = {}) => {
  const { getPool: gp, reevaluate } = { ...defaults, ...deps };
  const wrap = (fn) => async (req, res) => {
    try { return await fn(req, res); } catch (error) {
      logger.error('Admin cert ignores error:', error.message);
      return fail(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    }
  };
  const agentExists = async (q, agentId) => (await q('SELECT 1 FROM agent_devices WHERE id = $1', [agentId])).rows.length > 0;
  return {
    list: wrap(async (req, res) => {
      const { agentId } = req.params;
      if (!UUID_RE.test(agentId)) return fail(res, 400, 'Invalid agent id', 'INVALID_AGENT_ID');
      const q = await qfn(gp);
      if (!(await agentExists(q, agentId))) return fail(res, 404, 'Agent not found', 'AGENT_NOT_FOUND');
      const { rows } = await q(
        `SELECT id, serial_number, subject, reason, created_by, created_at
           FROM agent_cert_ignores WHERE agent_device_id = $1 ORDER BY created_at DESC`, [agentId]);
      return res.json({ success: true, data: rows });
    }),
    create: wrap(async (req, res) => {
      const { agentId } = req.params;
      if (!UUID_RE.test(agentId)) return fail(res, 400, 'Invalid agent id', 'INVALID_AGENT_ID');
      const v = validateIgnoreBody(req.body);
      if (!v.ok) return res.status(400).json({ success: false, message: 'Invalid input', code: 'INVALID_INPUT', errors: v.errors });
      const q = await qfn(gp);
      if (!(await agentExists(q, agentId))) return fail(res, 404, 'Agent not found', 'AGENT_NOT_FOUND');
      const { rows } = await q(
        `INSERT INTO agent_cert_ignores (agent_device_id, serial_number, subject, reason, created_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (agent_device_id, serial_number, subject) DO UPDATE SET reason = EXCLUDED.reason
         RETURNING id, serial_number, subject, reason, created_by, created_at`,
        [agentId, v.value.serial_number, v.value.subject, v.value.reason, req.user?.id ?? null]);
      logger.info(`Cert ignore added: agent=${agentId} serial=${JSON.stringify(v.value.serial_number)} by=${req.user?.id ?? 'unknown'}`);
      const result = await reevaluate(q, agentId);
      return res.status(201).json({ success: true, data: rows[0], severity: result.severity });
    }),
    remove: wrap(async (req, res) => {
      const { agentId, id } = req.params;
      if (!UUID_RE.test(agentId) || !UUID_RE.test(id)) return fail(res, 400, 'Invalid id', 'INVALID_ID');
      const q = await qfn(gp);
      // Scoped to the agent in the URL so an id from another device cannot be deleted through this one.
      const { rows } = await q(
        'DELETE FROM agent_cert_ignores WHERE id = $1 AND agent_device_id = $2 RETURNING id, serial_number', [id, agentId]);
      if (rows.length === 0) return fail(res, 404, 'Ignore entry not found', 'NOT_FOUND');
      logger.info(`Cert ignore removed: agent=${agentId} serial=${JSON.stringify(rows[0].serial_number)} by=${req.user?.id ?? 'unknown'}`);
      const result = await reevaluate(q, agentId);
      return res.json({ success: true, severity: result.severity });
    }),
  };
};

export const PERMISSION = 'manage.alert_rules.enable';
export const ROUTE_TABLE = [
  ['get', '/', PERMISSION, 'list'],
  ['post', '/', PERMISSION, 'create'],
  ['delete', '/:id', PERMISSION, 'remove'],
];

const router = express.Router({ mergeParams: true });
const handlers = buildHandlers();
for (const [method, path, permission, name] of ROUTE_TABLE) {
  router[method](path, authMiddleware, requirePermission(permission), handlers[name]);
}

export default router;
