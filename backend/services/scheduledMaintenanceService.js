/**
 * Scheduled host maintenance windows (docs/PRPs/host-maintenance-window.md, Decisions 2 and 3).
 *
 * Every exported function takes an optional injected `deps` ({ query, requestRun, createWindow,
 * cancelWindow, fire, audit, now }) so tests need no database; omitted deps are loaded lazily
 * (this also keeps this module free of an import cycle with hostMaintenanceService).
 * Functions that serve routes return { status, body }.
 */
import { randomUUID } from 'node:crypto';
import { REASON_MIN, REASON_MAX, isUuid } from './maintenanceWindowService.js';
import { MAINTENANCE_COMMAND } from '../utils/maintenanceWindow.js';

export const MIN_LEAD_MS = 2 * 60 * 1000;
export const MAX_LEAD_MS = 90 * 24 * 60 * 60 * 1000;
export const OVERLAP_MS = 30 * 60 * 1000;
/** A run due while the backend was down is dispatched only this late; after that it is 'missed'. */
export const GRACE_MS = 30 * 60 * 1000;
/** The device row does not carry the host's timeout, so the alert-mute window uses this. */
export const DEFAULT_WINDOW_MS = 2 * 60 * 60 * 1000;
/** A claimed row still without a command this long after the claim was interrupted by a crash. */
export const INTERRUPTED_AFTER_MS = 5 * 60 * 1000;
export const TICK_INTERVAL_MS = 60 * 1000;
export const FAILED_CHECK_TYPE = 'maintenance_window_failed';
export const MISSED_CHECK_TYPE = 'maintenance_window_missed';

const refuse = (status, code, message) => ({ status, body: { success: false, code, message } });

async function resolveDeps(deps) {
  if (deps) return deps;
  const [{ query }, host, mw, alerts, audit] = await Promise.all([
    import('../config/database.js'),
    import('./hostMaintenanceService.js'),
    import('./maintenanceWindowService.js'),
    import('./alertEscalationService.js'),
    import('./actionAuditService.js'),
  ]);
  return {
    query,
    requestRun: host.requestMaintenanceRun,
    expireStale: host.expireStaleCommands,
    createWindow: mw.createWindow,
    cancelWindow: mw.cancelWindow,
    fire: (input) => alerts.alertEscalationService.processHealthCheckResult(input),
    audit: audit.append,
    now: () => new Date(),
  };
}

const publicRow = (r) => ({
  id: r.id,
  agent_device_id: r.agent_device_id,
  run_at: r.run_at,
  dry_run: r.dry_run,
  status: r.status,
  created_by: r.created_by,
  command_id: r.command_id,
  reason: r.reason,
  outcome_note: r.outcome_note,
  created_at: r.created_at,
  dispatched_at: r.dispatched_at,
  finished_at: r.finished_at,
});

/** Validate and store a scheduled run plus its alert-mute window. Permission is the route's job. */
export async function scheduleRun({ deviceId, runAt, dryRun = false, reason, employeeId }, deps) {
  const d = await resolveDeps(deps);
  const now = d.now();
  if (!isUuid(deviceId)) return refuse(400, 'INVALID_ID', 'Invalid device id');
  if (typeof dryRun !== 'boolean') return refuse(400, 'INVALID_DRY_RUN', 'dry_run must be a boolean');
  const when = typeof runAt === 'string' ? Date.parse(runAt) : NaN;
  if (Number.isNaN(when)) return refuse(400, 'INVALID_RUN_AT', 'run_at must be an ISO date');
  if (when < now.getTime() + MIN_LEAD_MS) {
    return refuse(400, 'RUN_AT_TOO_SOON', 'run_at must be at least 2 minutes in the future');
  }
  if (when > now.getTime() + MAX_LEAD_MS) {
    return refuse(400, 'RUN_AT_TOO_FAR', 'run_at may be at most 90 days ahead');
  }
  const note = typeof reason === 'string' ? reason.trim() : '';
  if (note.length < REASON_MIN || note.length > REASON_MAX) {
    return refuse(400, 'INVALID_REASON', `reason must be ${REASON_MIN}-${REASON_MAX} characters`);
  }

  const dev = await d.query(
    `SELECT maintenance_window_available, maintenance_window_dry_run
       FROM agent_devices WHERE id = $1 AND soft_delete = false`,
    [deviceId]
  );
  if (!dev.rows[0]) return refuse(404, 'AGENT_NOT_FOUND', 'Agent not found or access denied');
  if (dev.rows[0].maintenance_window_available !== true) {
    return refuse(409, 'MAINTENANCE_WINDOW_UNAVAILABLE', 'This device does not report a maintenance window.');
  }
  if (dryRun && dev.rows[0].maintenance_window_dry_run !== true) {
    return refuse(409, 'MAINTENANCE_WINDOW_NO_DRY_RUN', 'This device does not offer a preview.');
  }

  const clash = await d.query(
    `SELECT id FROM scheduled_maintenance_runs
      WHERE agent_device_id = $1 AND status = 'queued' AND run_at > $2 AND run_at < $3 LIMIT 1`,
    [deviceId, new Date(when - OVERLAP_MS), new Date(when + OVERLAP_MS)]
  );
  if (clash.rows.length > 0) {
    return refuse(409, 'SCHEDULE_OVERLAP', 'Another run is already scheduled within 30 minutes of that time.');
  }

  const id = randomUUID();
  const startsAt = new Date(when);
  const label = dryRun ? 'preview' : 'run';
  const win = await d.createWindow(d.query, {
    agent_device_id: deviceId,
    starts_at: startsAt.toISOString(),
    ends_at: new Date(when + DEFAULT_WINDOW_MS).toISOString(),
    reason: `Scheduled maintenance ${label} ${id}: ${note}`.slice(0, REASON_MAX),
  }, employeeId);
  if (!win.ok) return refuse(404, 'AGENT_NOT_FOUND', 'Agent not found or access denied');

  let inserted;
  try {
    inserted = await d.query(
      `INSERT INTO scheduled_maintenance_runs
         (id, agent_device_id, run_at, dry_run, created_by, suppression_window_id, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [id, deviceId, startsAt, dryRun, employeeId, win.window.id, note]
    );
  } catch (err) {
    await d.cancelWindow(d.query, win.window.id, now).catch(() => {});
    throw err;
  }
  if (d.audit) {
    await d.audit({
      actionType: 'maintenance_window.schedule',
      actorEmployeeId: employeeId,
      agentDeviceId: deviceId,
      payload: { scheduled_run_id: id, run_at: startsAt.toISOString(), dry_run: dryRun },
    });
  }
  return { status: 201, body: { success: true, message: 'Run scheduled', data: publicRow(inserted.rows[0]) } };
}

/** Cancel a queued run (and its alert-mute window). Allowed only until it is dispatched. */
export async function cancelRun({ runId, deviceId, employeeId }, deps) {
  const d = await resolveDeps(deps);
  if (!isUuid(runId) || !isUuid(deviceId)) return refuse(400, 'INVALID_ID', 'Invalid id');
  const now = d.now();
  const res = await d.query(
    `UPDATE scheduled_maintenance_runs
        SET status = 'cancelled', finished_at = $3, updated_at = $3
      WHERE id = $1 AND agent_device_id = $2 AND status = 'queued'
      RETURNING id, suppression_window_id`,
    [runId, deviceId, now]
  );
  if (res.rows.length === 0) {
    const exists = await d.query(
      'SELECT status FROM scheduled_maintenance_runs WHERE id = $1 AND agent_device_id = $2',
      [runId, deviceId]
    );
    if (!exists.rows[0]) return refuse(404, 'RUN_NOT_FOUND', 'Scheduled run not found');
    return refuse(409, 'RUN_NOT_CANCELLABLE', 'Only a run that has not been dispatched can be cancelled.');
  }
  if (res.rows[0].suppression_window_id) {
    await d.cancelWindow(d.query, res.rows[0].suppression_window_id, now);
  }
  if (d.audit) {
    await d.audit({
      actionType: 'maintenance_window.schedule_cancel',
      actorEmployeeId: employeeId,
      agentDeviceId: deviceId,
      payload: { scheduled_run_id: runId },
    });
  }
  return { status: 200, body: { success: true, message: 'Scheduled run cancelled' } };
}

/** Upcoming (queued) plus the last 30 days of runs for one device, newest run time first. */
export async function listRuns(deviceId, deps) {
  const d = await resolveDeps(deps);
  if (!isUuid(deviceId)) return refuse(400, 'INVALID_ID', 'Invalid device id');
  const { rows } = await d.query(
    `SELECT id, agent_device_id, run_at, dry_run, status, created_by, command_id, reason,
            outcome_note, created_at, dispatched_at, finished_at
       FROM scheduled_maintenance_runs
      WHERE agent_device_id = $1 AND (status = 'queued' OR created_at > $2)
      ORDER BY run_at DESC LIMIT 50`,
    [deviceId, new Date(d.now().getTime() - 30 * 24 * 60 * 60 * 1000)]
  );
  return { status: 200, body: { success: true, data: rows.map(publicRow) } };
}

/** Raise a maintenance alert once per dedupeKey; never muted by the run's own suppression window. */
async function raiseAlert(d, { deviceId, checkType, severity, dedupeKey, label, description, payload }) {
  const seen = await d.query(
    `SELECT id FROM alert_history
      WHERE agent_id = $1 AND alert_type = 'health_check'
        AND (indicators_triggered ->> 'check_type') = $2
        AND (indicators_triggered -> 'payload' ->> 'dedupe_key') = $3
      LIMIT 1`,
    [deviceId, checkType, dedupeKey]
  );
  if (seen.rows.length > 0) return { fired: false, reason: 'deduped' };
  const dev = await d.query('SELECT business_id, device_name FROM agent_devices WHERE id = $1', [deviceId]);
  return d.fire({
    agent_device_id: deviceId,
    business_id: dev.rows[0]?.business_id ?? null,
    device_name: dev.rows[0]?.device_name,
    check_type: checkType,
    severity,
    label,
    description,
    payload: { ...payload, dedupe_key: dedupeKey },
    skipDedupe: true,
    bypassMaintenanceSuppression: true,
  });
}

/** A claimed row that will not run: record why, stop muting alerts for it, raise the alert. */
async function endWithoutRun(d, row, status, note) {
  const now = d.now();
  await d.query(
    `UPDATE scheduled_maintenance_runs
        SET status = $2, outcome_note = $3, finished_at = $4, updated_at = $4
      WHERE id = $1`,
    [row.id, status, note, now]
  );
  if (row.suppression_window_id) {
    await d.cancelWindow(d.query, row.suppression_window_id, now).catch(() => {});
  }
  const missed = status === 'missed';
  await raiseAlert(d, {
    deviceId: row.agent_device_id,
    checkType: missed ? MISSED_CHECK_TYPE : FAILED_CHECK_TYPE,
    severity: 'warning',
    dedupeKey: `run:${row.id}`,
    label: missed ? 'Scheduled maintenance window missed' : 'Scheduled maintenance window failed to start',
    description: `Scheduled maintenance ${row.dry_run ? 'preview' : 'run'} did not start: ${note}.`,
    payload: { scheduled_run_id: row.id, run_at: row.run_at, outcome: status, note },
  });
}

/** One dispatcher pass. Idempotent: each row is claimed atomically, so a second tick does nothing. */
export async function tickDispatch(deps) {
  const d = await resolveDeps(deps);
  const now = d.now();
  const due = await d.query(
    `SELECT id FROM scheduled_maintenance_runs
      WHERE status = 'queued' AND run_at <= $1 ORDER BY run_at LIMIT 50`,
    [now]
  );
  const summary = { claimed: 0, dispatched: 0, missed: 0, failed: 0, interrupted: 0 };
  // A claim whose command was never created (backend died in between) would stay 'dispatched' forever.
  const stuck = await d.query(
    `SELECT id FROM scheduled_maintenance_runs
      WHERE status = 'dispatched' AND command_id IS NULL AND dispatched_at < $1`,
    [new Date(now.getTime() - INTERRUPTED_AFTER_MS)]
  );
  for (const { id } of stuck.rows) {
    const flipped = await d.query(
      `UPDATE scheduled_maintenance_runs SET status = 'failed', updated_at = $2
        WHERE id = $1 AND status = 'dispatched' AND command_id IS NULL RETURNING *`,
      [id, now]
    );
    if (!flipped.rows[0]) continue;
    try {
      await endWithoutRun(d, flipped.rows[0], 'failed',
        'dispatch was interrupted (backend stopped before the command was created); not retried');
      summary.interrupted += 1;
    } catch (err) {
      console.error('Scheduled maintenance interrupted-row bookkeeping error:', err);
    }
  }
  // Expiry otherwise only runs when someone reads a device's commands; a run that never reports
  // back must still raise its alert, so sweep every device with an open maintenance command.
  if (d.expireStale) {
    const open = await d.query(
      `SELECT DISTINCT agent_device_id FROM agent_commands
        WHERE command_type = $1 AND status IN ('pending', 'delivered', 'executing')`,
      [MAINTENANCE_COMMAND]
    );
    for (const r of open.rows) {
      await d.expireStale(r.agent_device_id).catch((e) => console.error('Maintenance expiry sweep failed:', e));
    }
  }
  for (const { id } of due.rows) {
    const claim = await d.query(
      `UPDATE scheduled_maintenance_runs
          SET status = 'dispatched', dispatched_at = $2, updated_at = $2
        WHERE id = $1 AND status = 'queued' RETURNING *`,
      [id, now]
    );
    const row = claim.rows[0];
    if (!row) continue;
    summary.claimed += 1;
    try {
      if (now.getTime() - new Date(row.run_at).getTime() > GRACE_MS) {
        await endWithoutRun(d, row, 'missed', 'due while the backend was not running; past the 30 minute grace period, not retried');
        summary.missed += 1;
        continue;
      }
      const outcome = await d.requestRun({
        deviceId: row.agent_device_id, params: { dry_run: row.dry_run === true }, employeeId: row.created_by,
      });
      if (outcome.status === 200 && outcome.body?.success && outcome.body.data?.command_id) {
        await d.query(
          'UPDATE scheduled_maintenance_runs SET command_id = $2, updated_at = $3 WHERE id = $1',
          [row.id, outcome.body.data.command_id, now]
        );
        summary.dispatched += 1;
      } else {
        const b = outcome.body || {};
        await endWithoutRun(d, row, 'failed', `${b.code || outcome.status}: ${b.message || 'dispatch refused'}`);
        summary.failed += 1;
      }
    } catch (err) {
      console.error('Scheduled maintenance dispatch error:', err);
      summary.failed += 1;
      await endWithoutRun(d, row, 'failed', `dispatch error: ${err.message}`).catch((e2) => {
        console.error('Scheduled maintenance failure bookkeeping error:', e2);
      });
    }
  }
  return summary;
}

/**
 * A maintenance command reached an end state (agent result, stale-command expiry, rejection).
 * Marks the scheduled row done/failed and raises the failure alert. Safe to call repeatedly.
 */
export async function onCommandFinished(commandId, deps) {
  const d = await resolveDeps(deps);
  const { rows } = await d.query(
    `SELECT id, agent_device_id, command_type, command_params, status, error_message
       FROM agent_commands WHERE id = $1`,
    [commandId]
  );
  const cmd = rows[0];
  if (!cmd || cmd.command_type !== MAINTENANCE_COMMAND) return { handled: false };

  const failedStatuses = ['failed', 'completed_with_failures', 'cancelled'];
  const ok = cmd.status === 'completed';
  if (!ok && !failedStatuses.includes(cmd.status)) return { handled: false };

  const now = d.now();
  const note = ok ? null : (cmd.error_message || cmd.status);
  let run = (await d.query(
    `UPDATE scheduled_maintenance_runs
        SET status = $2, outcome_note = $3, finished_at = $4, updated_at = $4
      WHERE command_id = $1 AND status = 'dispatched'
      RETURNING id, dry_run`,
    [commandId, ok ? 'done' : 'failed', note, now]
  )).rows[0];
  if (ok) return { handled: true, status: 'done' };

  if (!run) {
    run = (await d.query(
      'SELECT id, dry_run FROM scheduled_maintenance_runs WHERE command_id = $1', [commandId]
    )).rows[0];
  }
  let dryRun = run ? run.dry_run === true : false;
  if (!run) {
    try {
      const p = typeof cmd.command_params === 'string' ? JSON.parse(cmd.command_params) : cmd.command_params;
      dryRun = p?.dry_run === true;
    } catch { /* keep default */ }
  }
  // A command that never ran (cancelled) is a warning; a real run that failed is critical.
  const severity = dryRun || cmd.status === 'cancelled' ? 'warning' : 'critical';
  await raiseAlert(d, {
    deviceId: cmd.agent_device_id,
    checkType: FAILED_CHECK_TYPE,
    severity,
    dedupeKey: run ? `run:${run.id}` : `cmd:${commandId}`,
    label: 'Maintenance window failed',
    description: `Maintenance ${dryRun ? 'preview' : 'run'} ended as ${cmd.status}: ${note}.`,
    payload: { scheduled_run_id: run?.id ?? null, command_id: commandId, status: cmd.status, note },
  });
  return { handled: true, status: 'failed', severity };
}

let tickTimer = null;
let ticking = false;

/** Start the 60 s dispatcher (errors logged and swallowed). Idempotent. */
export function startScheduledMaintenanceTick() {
  if (tickTimer) return;
  tickTimer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      await tickDispatch();
    } catch (err) {
      console.error('Scheduled maintenance tick failed:', err);
    } finally {
      ticking = false;
    }
  }, TICK_INTERVAL_MS);
  tickTimer.unref?.();
}

export function stopScheduledMaintenanceTick() {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
}
