import express from 'express';
import { logger } from '../../../utils/logger.js';
import { getPool } from '../../../config/database.js';
import { requirePermission } from '../../../middleware/permissionMiddleware.js';
import { permissionService } from '../../../services/permissionService.js';

const router = express.Router();
export const TIME_ENTRIES_PERMISSION = 'modify.service_request_time_entries.enable';
const VIEW_PERMISSION = 'view.service_requests.enable';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// An instant MUST carry a zone designator: a bare local string would be read in the server's TZ.
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const MIN_REASON = 3;
const MAX_REASON = 500;
const MAX_DESCRIPTION = 500;
const MAX_SPAN_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DESCRIPTION = 'Manual time entry';

const actingEmployeeId = (req) => req.user?.id || req.user?.employeeId || req.session?.userId || null;

/** Reason: required free text, trimmed, 3-500 chars. Returns {reason} or {error}. */
export function validateReason(raw) {
  if (typeof raw !== 'string') return { error: `Reason is required (${MIN_REASON}-${MAX_REASON} characters)` };
  const reason = raw.trim();
  if (reason.length < MIN_REASON || reason.length > MAX_REASON) {
    return { error: `Reason is required (${MIN_REASON}-${MAX_REASON} characters)` };
  }
  return { reason };
}

const parseInstant = (v) => {
  if (typeof v !== 'string' || !ISO_INSTANT_RE.test(v.trim())) return null;
  const d = new Date(v.trim());
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Pure validation of {start, end, reason, workDescription?}.
 * Returns {ok:true,value:{start,end,minutes,reason,workDescription}} or {ok:false,errors}.
 */
export function validateTimeEntryInput(body, now = new Date()) {
  const b = body && typeof body === 'object' ? body : {};
  const errors = [];
  const start = parseInstant(b.start);
  const end = parseInstant(b.end);
  if (!start) errors.push('start must be a valid date/time with a time zone (ISO 8601)');
  if (!end) errors.push('end must be a valid date/time with a time zone (ISO 8601)');
  const r = validateReason(b.reason);
  if (r.error) errors.push(r.error);
  let workDescription = DEFAULT_DESCRIPTION;
  if (b.workDescription !== undefined && b.workDescription !== null) {
    const wd = typeof b.workDescription === 'string' ? b.workDescription.trim() : '';
    if (!wd || wd.length > MAX_DESCRIPTION) errors.push(`workDescription must be 1-${MAX_DESCRIPTION} characters`);
    else workDescription = wd;
  }
  let minutes = null;
  if (start && end) {
    minutes = Math.round((end.getTime() - start.getTime()) / 60000);
    if (end.getTime() <= start.getTime() || minutes < 1) errors.push('end must be at least one minute after start');
    if (end.getTime() > now.getTime()) errors.push('end cannot be in the future');
    if (start.getTime() > now.getTime()) errors.push('start cannot be in the future');
    if (end.getTime() - start.getTime() > MAX_SPAN_MS) errors.push('an entry cannot span more than 24 hours');
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { start, end, minutes, reason: r.reason, workDescription } };
}

const snapshot = (row) => ({
  id: row.id,
  start: new Date(row.start_time).toISOString(),
  end: row.end_time ? new Date(row.end_time).toISOString() : null,
  minutes: row.duration_minutes ?? null,
  technicianId: row.technician_id,
  workDescription: row.work_description,
  isManual: !!row.is_manual
});

const fail = (res, code, message, errors) =>
  res.status(code).json({ success: false, message, ...(errors ? { errors } : {}) });

/**
 * Handler factory (pool, clock and permission lookup injectable for tests).
 * Every write: one transaction, request row locked FOR UPDATE, invoice => 409,
 * overlap => 409, append-only time_entry_audit row, status of the request untouched.
 */
export function makeTimeEntriesHandlers(getPoolFn, deps = {}) {
  const now = deps.now || (() => new Date());
  const canSeeReason = deps.canSeeReason || (async (req) => {
    const id = req.session?.userId;
    return !!id && await permissionService.checkPermission(id, TIME_ENTRIES_PERMISSION, { skipAuditLog: true });
  });

  // Runs fn(client, finish) inside a locked transaction; fn returns a response sender or throws.
  const withLockedRequest = async (req, res, fn) => {
    let client;
    try {
      const pool = await getPoolFn();
      client = await pool.connect();
      await client.query('BEGIN');
      const sr = await client.query(
        'SELECT id FROM service_requests WHERE id = $1 AND soft_delete = false FOR UPDATE',
        [req.params.id]
      );
      if (sr.rows.length === 0) { await client.query('ROLLBACK'); return fail(res, 404, 'Service request not found'); }
      const inv = await client.query('SELECT 1 FROM invoices WHERE service_request_id = $1 LIMIT 1', [req.params.id]);
      if (inv.rows.length > 0) {
        await client.query('ROLLBACK');
        return fail(res, 409, 'An invoice already exists for this request; time entries can no longer be changed');
      }
      const out = await fn(client);
      if (out && out.refuse) { await client.query('ROLLBACK'); return fail(res, out.code, out.message); }
      await client.query('COMMIT');
      return res.json({ success: true, data: out });
    } catch (error) {
      if (client) { try { await client.query('ROLLBACK'); } catch { /* connection already unusable */ } }
      logger.error('Error changing time entry:', error);
      return fail(res, 500, 'Failed to update time entries');
    } finally {
      if (client) client.release();
    }
  };

  const overlaps = async (client, requestId, start, end, excludeId) => {
    const base = `SELECT id FROM service_request_time_entries
        WHERE service_request_id = $1
          AND start_time < $3
          AND COALESCE(end_time, NOW()) > $2`;
    const r = excludeId
      ? await client.query(`${base} AND id <> $4 LIMIT 1`, [requestId, start, end, excludeId])
      : await client.query(`${base} LIMIT 1`, [requestId, start, end]);
    return r.rows.length > 0;
  };

  const audit = (client, requestId, entryId, action, before, after, reason, employeeId) =>
    client.query(
      `INSERT INTO time_entry_audit (service_request_id, time_entry_id, action, before, after, reason, employee_id)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)`,
      [requestId, entryId, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, reason, employeeId]
    );

  const syncTotal = (client, requestId) =>
    client.query(
      `UPDATE service_requests
          SET total_work_duration_minutes = (
            SELECT COALESCE(SUM(duration_minutes), 0) FROM service_request_time_entries WHERE service_request_id = $1
          )
        WHERE id = $1`,
      [requestId]
    );

  const checkIds = (req, res, needEntry) => {
    if (!UUID_RE.test(req.params.id)) { fail(res, 400, 'Invalid service request id'); return false; }
    if (needEntry && !UUID_RE.test(req.params.entryId)) { fail(res, 400, 'Invalid time entry id'); return false; }
    return true;
  };

  const loadClosedEntry = async (client, req) => {
    const cur = await client.query(
      `SELECT id, technician_id, start_time, end_time, duration_minutes, work_description, is_manual
         FROM service_request_time_entries WHERE id = $1 AND service_request_id = $2 FOR UPDATE`,
      [req.params.entryId, req.params.id]
    );
    if (cur.rows.length === 0) return { refuse: true, code: 404, message: 'Time entry not found' };
    if (!cur.rows[0].end_time) return { refuse: true, code: 400, message: 'This entry is still running; stop it first' };
    return { row: cur.rows[0] };
  };

  return {
    async list(req, res) {
      if (!checkIds(req, res, false)) return undefined;
      try {
        const pool = await getPoolFn();
        const r = await pool.query(
          `SELECT te.id, te.start_time, te.end_time, te.duration_minutes, te.is_manual, te.manual_reason,
                  CONCAT(e.first_name, ' ', e.last_name) AS technician_name
             FROM service_request_time_entries te
             JOIN employees e ON e.id = te.technician_id
            WHERE te.service_request_id = $1
            ORDER BY te.start_time, te.created_at`,
          [req.params.id]
        );
        const withReason = await canSeeReason(req);
        const entries = r.rows.map((row) => ({
          id: row.id,
          start: new Date(row.start_time).toISOString(),
          end: row.end_time ? new Date(row.end_time).toISOString() : null,
          minutes: row.duration_minutes ?? null,
          isManual: !!row.is_manual,
          technicianName: row.technician_name,
          ...(withReason ? { reason: row.manual_reason || null } : {})
        }));
        return res.json({ success: true, data: { entries } });
      } catch (error) {
        logger.error('Error listing time entries:', error);
        return fail(res, 500, 'Failed to load time entries');
      }
    },

    async add(req, res) {
      if (!checkIds(req, res, false)) return undefined;
      const v = validateTimeEntryInput(req.body, now());
      if (!v.ok) return fail(res, 400, v.errors.join('; '), v.errors);
      const employeeId = actingEmployeeId(req);
      if (!employeeId) return fail(res, 400, 'Employee ID not found in session');
      const { start, end, minutes, reason, workDescription } = v.value;
      return withLockedRequest(req, res, async (client) => {
        if (await overlaps(client, req.params.id, start, end, null)) {
          return { refuse: true, code: 409, message: 'This time overlaps another entry on this request' };
        }
        const ins = await client.query(
          `INSERT INTO service_request_time_entries (
             service_request_id, technician_id, start_time, end_time, duration_minutes, work_description,
             is_manual, manual_reason, manual_by_employee_id, manual_at
           ) VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8, NOW())
           RETURNING id`,
          [req.params.id, employeeId, start, end, minutes, workDescription, reason, employeeId]
        );
        const after = {
          id: ins.rows[0].id, start: start.toISOString(), end: end.toISOString(), minutes,
          technicianId: employeeId, workDescription, isManual: true
        };
        await audit(client, req.params.id, ins.rows[0].id, 'add', null, after, reason, employeeId);
        await syncTotal(client, req.params.id);
        return { id: ins.rows[0].id, start: after.start, end: after.end, minutes };
      });
    },

    async edit(req, res) {
      if (!checkIds(req, res, true)) return undefined;
      const v = validateTimeEntryInput(req.body, now());
      if (!v.ok) return fail(res, 400, v.errors.join('; '), v.errors);
      const employeeId = actingEmployeeId(req);
      if (!employeeId) return fail(res, 400, 'Employee ID not found in session');
      const { start, end, minutes, reason } = v.value;
      return withLockedRequest(req, res, async (client) => {
        const cur = await loadClosedEntry(client, req);
        if (cur.refuse) return cur;
        if (await overlaps(client, req.params.id, start, end, req.params.entryId)) {
          return { refuse: true, code: 409, message: 'This time overlaps another entry on this request' };
        }
        await client.query(
          `UPDATE service_request_time_entries
              SET start_time = $3, end_time = $4, duration_minutes = $5,
                  is_manual = true, manual_reason = $6, manual_by_employee_id = $7, manual_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1 AND service_request_id = $2`,
          [req.params.entryId, req.params.id, start, end, minutes, reason, employeeId]
        );
        const before = snapshot(cur.row);
        const after = { ...before, start: start.toISOString(), end: end.toISOString(), minutes, isManual: true };
        await audit(client, req.params.id, req.params.entryId, 'edit', before, after, reason, employeeId);
        await syncTotal(client, req.params.id);
        return { id: req.params.entryId, start: after.start, end: after.end, minutes };
      });
    },

    async remove(req, res) {
      if (!checkIds(req, res, true)) return undefined;
      const r = validateReason(req.body?.reason);
      if (r.error) return fail(res, 400, r.error, [r.error]);
      const employeeId = actingEmployeeId(req);
      if (!employeeId) return fail(res, 400, 'Employee ID not found in session');
      return withLockedRequest(req, res, async (client) => {
        const cur = await loadClosedEntry(client, req);
        if (cur.refuse) return cur;
        await client.query(
          'DELETE FROM service_request_time_entries WHERE id = $1 AND service_request_id = $2',
          [req.params.entryId, req.params.id]
        );
        await audit(client, req.params.id, req.params.entryId, 'delete', snapshot(cur.row), null, r.reason, employeeId);
        await syncTotal(client, req.params.id);
        return { id: req.params.entryId };
      });
    }
  };
}

const handlers = makeTimeEntriesHandlers(getPool);

/** GET /api/admin/service-requests/:id/time-entries */
router.get('/service-requests/:id/time-entries', requirePermission(VIEW_PERMISSION), handlers.list);
/** POST /api/admin/service-requests/:id/time-entries  {start, end, reason, workDescription?} */
router.post('/service-requests/:id/time-entries', requirePermission(TIME_ENTRIES_PERMISSION), handlers.add);
/** PUT /api/admin/service-requests/:id/time-entries/:entryId  {start, end, reason} */
router.put('/service-requests/:id/time-entries/:entryId', requirePermission(TIME_ENTRIES_PERMISSION), handlers.edit);
/** DELETE /api/admin/service-requests/:id/time-entries/:entryId  {reason} */
router.delete('/service-requests/:id/time-entries/:entryId', requirePermission(TIME_ENTRIES_PERMISSION), handlers.remove);

export default router;
