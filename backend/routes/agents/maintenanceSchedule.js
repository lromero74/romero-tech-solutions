/**
 * Staff-only scheduling of host maintenance windows (docs/PRPs/host-maintenance-window.md).
 *   POST   /:agent_id/maintenance-window/schedule           { run_at, dry_run?, reason }
 *   GET    /:agent_id/maintenance-window/schedule
 *   DELETE /:agent_id/maintenance-window/schedule/:run_id
 * Clients never reach these routes (requireEmployee + permission) and scheduled rows are never
 * included in any client payload.
 */
import express from 'express';
import { logger } from '../../utils/logger.js';
import { authMiddleware, requireEmployee } from '../../middleware/authMiddleware.js';
import { requirePermission } from '../../middleware/permissionMiddleware.js';
import { MAINTENANCE_PERMISSION } from '../../utils/maintenanceWindow.js';
import { scheduleRun, cancelRun, listRuns } from '../../services/scheduledMaintenanceService.js';

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const guard = [authMiddleware, requireEmployee, requirePermission(MAINTENANCE_PERMISSION)];

const invalidId = () => ({ status: 400, body: { success: false, message: 'Invalid id', code: 'INVALID_ID' } });

const handle = (action, fn) => async (req, res) => {
  try {
    const outcome = await fn(req);
    return res.status(outcome.status).json(outcome.body);
  } catch (error) {
    logger.error(`Maintenance schedule ${action} error:`, error);
    return res.status(500).json({ success: false, message: `Failed to ${action} scheduled run` });
  }
};

export const scheduleHandler = handle('create', (req) => {
  const { agent_id } = req.params;
  if (!UUID_RE.test(agent_id)) return invalidId();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  return scheduleRun({
    deviceId: agent_id,
    runAt: body.run_at,
    dryRun: body.dry_run === undefined ? false : body.dry_run,
    reason: body.reason,
    employeeId: req.user.id,
  });
});

export const listHandler = handle('list', (req) => {
  if (!UUID_RE.test(req.params.agent_id)) return invalidId();
  return listRuns(req.params.agent_id);
});

export const cancelHandler = handle('cancel', (req) => {
  const { agent_id, run_id } = req.params;
  if (!UUID_RE.test(agent_id) || !UUID_RE.test(run_id)) return invalidId();
  return cancelRun({ runId: run_id, deviceId: agent_id, employeeId: req.user.id });
});

router.post('/:agent_id/maintenance-window/schedule', ...guard, scheduleHandler);
router.get('/:agent_id/maintenance-window/schedule', ...guard, listHandler);
router.delete('/:agent_id/maintenance-window/schedule/:run_id', ...guard, cancelHandler);

export default router;
