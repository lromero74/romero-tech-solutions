/**
 * Staff monthly-report controls. Mounted at /api/admin/monthly-reports.
 *   GET  /                          view.fleet_reports.enable     businesses + toggle + latest log status
 *   GET  /log                       view.fleet_reports.enable     send log (newest first, max 100)
 *   GET  /:businessId/preview       view.fleet_reports.enable     last closed month as HTML (?format=json -> {html, subject})
 *   POST /:businessId/test          manage.monthly_reports.enable sends a copy to the CURRENT STAFF USER's own email only
 *   PUT  /:businessId/settings      manage.monthly_reports.enable body {enabled: boolean}
 * businessId is validated as a UUID; the test recipient is never taken from the request.
 */
import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import { loadMonthlyReport, previousMonthPeriod, renderReportHtml, reportSubject } from '../../services/monthlyReportService.js';
import { sendReportToRecipients } from '../../services/monthlyReportDelivery.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/;
const defaults = { getPool, load: loadMonthlyReport, sender: undefined, now: () => new Date() };
const fail = (res, status, message, code) => res.status(status).json({ success: false, message, code });

export const SQL = {
  list: `SELECT b.id AS business_id, b.business_name, b.monthly_report_enabled,
                l.period_start AS last_period_start, l.status AS last_status, l.sent_at AS last_sent_at,
                l.recipient_count AS last_recipient_count
           FROM businesses b
           LEFT JOIN LATERAL (SELECT period_start, status, sent_at, recipient_count FROM monthly_report_log
                               WHERE business_id = b.id ORDER BY period_start DESC LIMIT 1) l ON true
          WHERE b.is_active = true
          ORDER BY b.business_name`,
  log: `SELECT l.id, l.business_id, b.business_name, l.period_start, l.period_end, l.claimed_at, l.sent_at, l.recipient_count, l.status
          FROM monthly_report_log l JOIN businesses b ON b.id = l.business_id
         ORDER BY l.claimed_at DESC LIMIT 100`,
  setEnabled: `UPDATE businesses SET monthly_report_enabled = $2 WHERE id = $1::uuid RETURNING id, business_name, monthly_report_enabled`
};

export const buildHandlers = (deps = {}) => {
  const { getPool: gp, load, sender, now } = { ...defaults, ...deps };
  const qfn = async () => { const pool = await gp(); return (text, params) => pool.query(text, params); };
  const wrap = (fn) => async (req, res) => {
    try { return await fn(req, res); } catch (error) {
      console.error('Admin monthly reports error:', error.message);
      return fail(res, 500, 'Internal server error', 'INTERNAL_ERROR');
    }
  };
  const bizId = (req, res) => {
    const id = req.params.businessId;
    if (typeof id !== 'string' || !UUID_RE.test(id)) { fail(res, 400, 'Invalid businessId', 'INVALID_BUSINESS_ID'); return null; }
    return id;
  };
  const build = async (q, id) => { const at = now(); return load(q, id, previousMonthPeriod(at), { now: at }); };

  return {
    list: wrap(async (req, res) => {
      const q = await qfn();
      res.json({ success: true, data: (await q(SQL.list, [])).rows });
    }),
    log: wrap(async (req, res) => {
      const q = await qfn();
      res.json({ success: true, data: (await q(SQL.log, [])).rows });
    }),
    preview: wrap(async (req, res) => {
      const id = bizId(req, res); if (!id) return;
      const report = await build(await qfn(), id);
      const html = renderReportHtml(report);
      if (req.query?.format === 'json') return res.json({ success: true, data: { html, subject: reportSubject(report) } });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      return res.send(html);
    }),
    sendTest: wrap(async (req, res) => {
      const id = bizId(req, res); if (!id) return;
      const to = typeof req.user?.email === 'string' ? req.user.email.trim() : '';
      if (!EMAIL_RE.test(to)) return fail(res, 400, 'Your account has no valid email address', 'NO_STAFF_EMAIL');
      const report = await build(await qfn(), id);
      const { sent } = await sendReportToRecipients(report, [to], sender);
      if (!sent) return fail(res, 502, 'Test email could not be sent', 'SEND_FAILED');
      return res.json({ success: true, data: { sent: 1 } });
    }),
    setEnabled: wrap(async (req, res) => {
      const id = bizId(req, res); if (!id) return;
      const enabled = req.body?.enabled;
      if (typeof enabled !== 'boolean') return fail(res, 400, 'enabled must be true or false', 'INVALID_ENABLED');
      const q = await qfn();
      const { rows } = await q(SQL.setEnabled, [id, enabled]);
      if (!rows.length) return fail(res, 404, 'Business not found', 'NOT_FOUND');
      return res.json({ success: true, data: rows[0] });
    })
  };
};

export const ROUTE_TABLE = [
  ['get', '/', 'view.fleet_reports.enable', 'list'],
  ['get', '/log', 'view.fleet_reports.enable', 'log'],
  ['get', '/:businessId/preview', 'view.fleet_reports.enable', 'preview'],
  ['post', '/:businessId/test', 'manage.monthly_reports.enable', 'sendTest'],
  ['put', '/:businessId/settings', 'manage.monthly_reports.enable', 'setEnabled']
];

const router = express.Router();
const handlers = buildHandlers();
for (const [method, path, permission, name] of ROUTE_TABLE) {
  router[method](path, authMiddleware, requirePermission(permission), handlers[name]);
}

export default router;
