/**
 * Safe automatic restart of services that went down unexpectedly (docs/PRPs/service-recovery.md, slice B).
 *
 * The SERVER decides; the agent is unchanged. Every 60 s, for each device that has BOTH
 * service_restart_enabled and auto_restart_enabled, the latest metrics row is read and a service that
 * has been unexpectedly down for 5 minutes gets ONE ordinary restart_service command (same pipeline
 * and open-command guard as slice A). Unexpectedly down means either severity "critical" with status
 * stopped/failed, or status "stopped" with the agent's auto-start flag `enabled === true` (any
 * severity). Demand-start services (enabled false/missing) and non-critical "failed" are excluded.
 *
 * Same shape as deviceOfflineAlerts.js: a pure decision function (`decideAutoRestart`), a pure
 * outcome judge, and an async sweep with injected deps so the alert pipeline is never imported here.
 * Maintenance: the in_maintenance SQL below mirrors deviceOfflineAlerts CANDIDATES_SQL and reuses its
 * exported MAINTENANCE_GRACE_MINUTES (that module is not edited here, so the EXISTS clause is repeated).
 */
import { v4 as uuidv4 } from 'uuid';
import { query as dbQuery } from '../config/database.js';
import { MAINTENANCE_GRACE_MINUTES } from './deviceOfflineAlerts.js';
import { append as appendAudit } from './actionAuditService.js';
import { insertRestartCommand } from '../utils/serviceRestart.js';

export const AUTO_RESTART_CHECK_TYPE = 'service_auto_restart';
export const AUTO_RESTART_AUDIT_TYPE = 'service_auto_restart.attempt';
export const AUTO_RESTART_OUTCOME_AUDIT_TYPE = 'service_auto_restart.outcome';
export const AUTO_RESTART_PAUSED_AUDIT_TYPE = 'service_auto_restart.paused';
export const DOWN_MINUTES_BEFORE_ATTEMPT = 5;
export const MIN_MINUTES_BETWEEN_ATTEMPTS = 60;
export const MAX_FAILED_ATTEMPTS = 2;
export const MAX_SUCCESSFUL_RESTARTS_PER_WINDOW = 2;
export const FLAP_WINDOW_HOURS = 24;
export const METRICS_STALE_MINUTES = 3;
// The agent re-checks services every 5 minutes; a service's own last_checked older than this is not
// a fresh observation (5 min recheck + slack).
export const SERVICE_OBSERVATION_STALE_MINUTES = 7;
export const TICK_INTERVAL_MS = 60 * 1000;

const MIN = 60 * 1000;
const DOWN = new Set(['stopped', 'failed']);
const OPEN = new Set(['pending', 'delivered', 'executing']);

const toMs = (v) => {
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** Pure. Successful automatic restarts still counted: 0 when there is no window or it is 24 h old. */
export function effectiveRestartCount(state, nowMs) {
  const start = state && state.restarts_window_start ? toMs(state.restarts_window_start) : null;
  if (start === null || nowMs - start >= FLAP_WINDOW_HOURS * 60 * MIN) return 0;
  return state.restarts_in_window || 0;
}

/** Device-level switches. `device` is a row of agent_devices (+ auto_restart_enabled_by). */
export function deviceEligible(d) {
  return !!d
    && d.auto_restart_enabled === true && d.service_restart_enabled === true
    && d.is_active === true && d.soft_delete === false
    && d.monitoring_enabled === true && d.is_trial !== true
    && !!d.auto_restart_enabled_by;
}

/**
 * Pure. One device + one service -> what to do. Never touches a clock or DB.
 * input: { nowMs, device, metricsAt, inMaintenance, openCommand, service:{name,status,severity,last_checked},
 *          state:{down_since,attempts,last_attempt_at,gave_up}|null }
 * returns { action: 'skip'|'reset'|'mark_down'|'attempt'|'paused', reason, downMinutes?, attemptNo?, alert? }
 */
export function decideAutoRestart({ nowMs, device, metricsAt, inMaintenance, openCommand, service, state }) {
  const skip = (reason) => ({ action: 'skip', reason });
  if (!deviceEligible(device)) return skip('device_not_eligible');
  const mAt = toMs(metricsAt);
  if (mAt === null || nowMs - mAt > METRICS_STALE_MINUTES * MIN) return skip('metrics_stale');

  const hasState = !!state && (state.down_since || state.attempts > 0 || state.gave_up || state.last_attempt_at);
  if (service.status === 'running') return hasState ? { action: 'reset', reason: 'running' } : skip('running');

  const criticalDown = service.severity === 'critical' && DOWN.has(service.status);
  const autoStartStopped = service.status === 'stopped' && service.enabled === true;
  if (!criticalDown && !autoStartStopped) return skip('not_unexpectedly_down');
  const seen = toMs(service.last_checked);
  if (seen === null || nowMs - seen > SERVICE_OBSERVATION_STALE_MINUTES * MIN) return skip('observation_stale');
  if (inMaintenance) return skip('maintenance');

  const since = state && state.down_since ? toMs(state.down_since) : null;
  if (since === null) return { action: 'mark_down', reason: 'first_down_observation' };

  if (state.gave_up || state.attempts >= MAX_FAILED_ATTEMPTS) return skip('gave_up');
  const downMinutes = Math.floor((nowMs - since) / MIN);
  if (nowMs - since < DOWN_MINUTES_BEFORE_ATTEMPT * MIN) return skip('not_down_long_enough');
  if (effectiveRestartCount(state, nowMs) >= MAX_SUCCESSFUL_RESTARTS_PER_WINDOW) {
    return { action: 'paused', reason: 'flapping_paused', alert: !state.flap_alerted };
  }
  const last = state.last_attempt_at ? toMs(state.last_attempt_at) : null;
  if (last !== null && nowMs - last < MIN_MINUTES_BETWEEN_ATTEMPTS * MIN) return skip('hourly_limit');
  if (openCommand) return skip('command_open');
  return { action: 'attempt', reason: 'due', downMinutes, attemptNo: (state.attempts || 0) + 1 };
}

/**
 * Pure. null while the command is still open; otherwise { success, detail }.
 * completed + stdout JSON status_after === 'running' is success; anything else is failure.
 */
export function judgeOutcome(cmd) {
  if (!cmd || OPEN.has(cmd.status)) return null;
  if (cmd.status === 'completed') {
    let after = null;
    try { after = JSON.parse(String(cmd.stdout ?? '').trim()).status_after; } catch { /* not JSON */ }
    if (after === 'running') return { success: true, detail: 'running' };
    return { success: false, detail: after ? `status after restart: ${after}` : 'the agent did not confirm the service is running' };
  }
  return { success: false, detail: cmd.error_message || `command ${cmd.status}` };
}

const parseServices = (raw) => {
  let v = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return []; } }
  return Array.isArray(v) ? v.filter((s) => s && typeof s.name === 'string' && s.name) : [];
};

const alertFor = (device, kind, service, extra) => {
  const who = device.device_name || 'A device';
  const base = { agent_device_id: device.id, business_id: device.business_id, device_name: device.device_name, check_type: AUTO_RESTART_CHECK_TYPE };
  if (kind === 'attempt') {
    return { ...base, severity: 'warning', label: 'Service restarting',
      description: `${who}: the service "${service}" has been down for ${extra.downMinutes} minutes, so RTS is restarting it automatically (attempt ${extra.attemptNo} of ${MAX_FAILED_ATTEMPTS}).`,
      payload: { service, command_id: extra.commandId, attempt_no: extra.attemptNo, down_minutes: extra.downMinutes } };
  }
  if (kind === 'paused') {
    return { ...base, severity: 'critical', label: 'Service keeps stopping',
      description: `${who}: the service "${service}" keeps stopping: RTS restarted it twice in 24 hours and it went down again, so automatic restart is paused for this service; please check why it stops.`,
      payload: { service } };
  }
  const more = extra.gaveUp
    ? ' RTS will not try again until the service is seen running; please check it.'
    : ' RTS will try once more in about an hour.';
  return { ...base, severity: 'critical', label: 'Service did not recover',
    description: `${who}: the service "${service}" is still down after RTS restarted it automatically (attempt ${extra.attemptNo} of ${MAX_FAILED_ATTEMPTS}; ${extra.detail}).${more}`,
    payload: { service, command_id: extra.commandId, attempt_no: extra.attemptNo, gave_up: extra.gaveUp } };
};

const CANDIDATES_SQL = `
  SELECT d.id, d.business_id, d.device_name, d.is_active, d.soft_delete, d.monitoring_enabled, d.is_trial,
         d.service_restart_enabled, d.auto_restart_enabled, d.auto_restart_enabled_by,
         m.collected_at, m.services_data,
         EXISTS (
           SELECT 1 FROM agent_commands c
            WHERE c.agent_device_id = d.id
              AND c.command_type = 'run_maintenance_window'
              AND (c.status IN ('delivered', 'executing')
                   OR (c.status IN ('completed', 'completed_with_failures', 'failed')
                       AND c.completed_at > NOW() - make_interval(mins => $1::int)))
         ) AS in_maintenance
    FROM agent_devices d
    JOIN LATERAL (
      SELECT collected_at, services_data FROM agent_metrics
       WHERE agent_device_id = d.id ORDER BY collected_at DESC LIMIT 1
    ) m ON true
   WHERE d.is_active = true AND d.soft_delete = false
     AND d.monitoring_enabled = true AND d.is_trial IS NOT TRUE
     AND d.auto_restart_enabled = true AND d.service_restart_enabled = true`;

const UPSERT_SQL = `
  INSERT INTO service_recovery_state
    (agent_device_id, service_name, down_since, attempts, last_attempt_at, last_command_id, gave_up,
     restarts_in_window, restarts_window_start, flap_alerted, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
  ON CONFLICT (agent_device_id, service_name) DO UPDATE SET
    down_since = EXCLUDED.down_since, attempts = EXCLUDED.attempts,
    last_attempt_at = EXCLUDED.last_attempt_at, last_command_id = EXCLUDED.last_command_id,
    gave_up = EXCLUDED.gave_up, restarts_in_window = EXCLUDED.restarts_in_window,
    restarts_window_start = EXCLUDED.restarts_window_start, flap_alerted = EXCLUDED.flap_alerted,
    updated_at = NOW()`;

/**
 * deps: { query, queueRestart({commandId,deviceId,service,employeeId}) -> bool inserted,
 *         fire(input), audit(args), resolve?(input), now() -> Date }.
 * Returns { attempts: n, outcomes: n, skipped: n }.
 */
export async function runServiceAutoRestartSweep(deps) {
  const out = { attempts: 0, outcomes: 0, skipped: 0 };
  const nowMs = deps.now().getTime();
  const nowIso = new Date(nowMs).toISOString();
  const { rows: devices } = await deps.query(CANDIDATES_SQL, [MAINTENANCE_GRACE_MINUTES]);
  if (devices.length === 0) return out;
  const ids = devices.map((d) => d.id);

  const stateRows = (await deps.query('SELECT * FROM service_recovery_state WHERE agent_device_id = ANY($1::uuid[])', [ids])).rows;
  const openRows = (await deps.query(
    `SELECT agent_device_id, command_params->>'service' AS service FROM agent_commands
      WHERE command_type = 'restart_service' AND status IN ('pending','delivered','executing')
        AND agent_device_id = ANY($1::uuid[])`, [ids])).rows;
  const open = new Set(openRows.map((r) => `${r.agent_device_id}\u0000${r.service}`));
  const cmdIds = stateRows.map((s) => s.last_command_id).filter(Boolean);
  const cmds = new Map();
  if (cmdIds.length) {
    const r = await deps.query('SELECT id, status, stdout, error_message FROM agent_commands WHERE id = ANY($1::uuid[])', [cmdIds]);
    for (const c of r.rows) cmds.set(c.id, c);
  }
  const states = new Map(stateRows.map((s) => [`${s.agent_device_id}\u0000${s.service_name}`, { ...s }]));
  const save = (deviceId, name, s) => deps.query(UPSERT_SQL, [deviceId, name, s.down_since ?? null, s.attempts ?? 0, s.last_attempt_at ?? null, s.last_command_id ?? null, s.gave_up === true,
    s.restarts_in_window ?? 0, s.restarts_window_start ?? null, s.flap_alerted === true]);

  for (const device of devices) {
    // 1. Record the outcome of the command queued earlier (once; last_command_id is then cleared).
    const monitored = parseServices(device.services_data);
    const runningNow = new Set(monitored.filter((x) => x.status === 'running').map((x) => x.name));
    for (const st of states.values()) {
      if (st.agent_device_id !== device.id || !st.last_command_id) continue;
      const verdict = judgeOutcome(cmds.get(st.last_command_id));
      if (!verdict) continue;
      const commandId = st.last_command_id;
      const service = st.service_name;
      // A failure that arrives after the service is already seen running again is not a failed budget.
      const lateFailure = !verdict.success && runningNow.has(service);
      const detail = lateFailure ? 'service was running again before the result arrived' : verdict.detail;
      if (verdict.success) {
        st.attempts = 0; st.gave_up = false;
        if (effectiveRestartCount(st, nowMs) > 0) {
          st.restarts_in_window = effectiveRestartCount(st, nowMs) + 1;
        } else { // no live window: start a new one
          st.restarts_in_window = 1; st.restarts_window_start = nowIso; st.flap_alerted = false;
        }
      } else if (!lateFailure) {
        st.attempts = (st.attempts || 0) + 1;
        st.gave_up = st.attempts >= MAX_FAILED_ATTEMPTS;
      }
      st.last_command_id = null;
      await save(device.id, service, st);
      await deps.audit({
        actionType: AUTO_RESTART_OUTCOME_AUDIT_TYPE,
        actorEmployeeId: device.auto_restart_enabled_by,
        actorBusinessId: device.business_id,
        agentDeviceId: device.id,
        payload: { command_id: commandId, service, automatic: true, success: verdict.success, detail, attempts: st.attempts || 0, gave_up: st.gave_up === true },
      });
      if (verdict.success) {
        if (deps.resolve) await deps.resolve({ agent_device_id: device.id, check_type: AUTO_RESTART_CHECK_TYPE, severity: 'info' });
      } else if (!lateFailure) {
        await deps.fire(alertFor(device, 'failure', service, { commandId, attemptNo: st.attempts, gaveUp: st.gave_up, detail }));
      }
      out.outcomes += 1;
    }

    // 2. Decide per monitored service.
    const maint = device.in_maintenance === true;
    for (const service of monitored) {
      const key = `${device.id}\u0000${service.name}`;
      const state = states.get(key) || null;
      const d = decideAutoRestart({
        nowMs, device, metricsAt: device.collected_at, inMaintenance: maint,
        openCommand: open.has(key), service, state,
      });
      if (d.action === 'skip') { out.skipped += 1; continue; }
      if (d.action === 'reset') {
        const had = state.attempts > 0 || state.gave_up;
        // restarts_in_window / restarts_window_start / flap_alerted are deliberately NOT cleared here.
        const fresh = { down_since: null, attempts: 0, last_attempt_at: null, last_command_id: state.last_command_id ?? null, gave_up: false };
        const merged = { ...state, ...fresh };
        states.set(key, merged);
        await save(device.id, service.name, merged);
        if (had && deps.resolve) await deps.resolve({ agent_device_id: device.id, check_type: AUTO_RESTART_CHECK_TYPE, severity: 'info' });
        continue;
      }
      if (d.action === 'mark_down') {
        const next = { ...(state || { attempts: 0, gave_up: false }), agent_device_id: device.id, service_name: service.name, down_since: nowIso };
        states.set(key, next);
        await save(device.id, service.name, next);
        continue;
      }
      if (d.action === 'paused') {
        if (!d.alert) { out.skipped += 1; continue; }
        await deps.audit({
          actionType: AUTO_RESTART_PAUSED_AUDIT_TYPE,
          actorEmployeeId: device.auto_restart_enabled_by,
          actorBusinessId: device.business_id,
          agentDeviceId: device.id,
          payload: { service: service.name, automatic: true, restarts_in_window: effectiveRestartCount(state, nowMs),
            window_started_at: new Date(toMs(state.restarts_window_start)).toISOString() },
        });
        const next = { ...state, flap_alerted: true };
        states.set(key, next);
        await save(device.id, service.name, next);
        await deps.fire(alertFor(device, 'paused', service.name, {}));
        out.skipped += 1;
        continue;
      }
      // attempt
      const commandId = uuidv4();
      // Audit first: an automatic restart must never exist without its record.
      await deps.audit({
        actionType: AUTO_RESTART_AUDIT_TYPE,
        actorEmployeeId: device.auto_restart_enabled_by,
        actorBusinessId: device.business_id,
        agentDeviceId: device.id,
        payload: { command_id: commandId, service: service.name, automatic: true, down_minutes: d.downMinutes, attempt_no: d.attemptNo },
      });
      const queued = await deps.queueRestart({ commandId, deviceId: device.id, service: service.name, employeeId: device.auto_restart_enabled_by });
      if (!queued) { out.skipped += 1; continue; } // already open (409/ON CONFLICT): not an error
      const next = { ...state, agent_device_id: device.id, service_name: service.name, last_attempt_at: nowIso, last_command_id: commandId };
      if (state.restarts_window_start && effectiveRestartCount(state, nowMs) === 0) { // window expired: start fresh
        next.restarts_in_window = 0; next.restarts_window_start = null; next.flap_alerted = false;
      }
      states.set(key, next);
      await save(device.id, service.name, next);
      await deps.fire(alertFor(device, 'attempt', service.name, { commandId, downMinutes: d.downMinutes, attemptNo: d.attemptNo }));
      out.attempts += 1;
    }
  }
  return out;
}

// --- production wiring + 60 s tick ------------------------------------------

async function runProduction() {
  const { alertEscalationService, resolveClearedHealthCheckAlerts } = await import('./alertEscalationService.js');
  return runServiceAutoRestartSweep({
    query: (...a) => dbQuery(...a),
    queueRestart: ({ commandId, deviceId, service, employeeId }) =>
      insertRestartCommand({ commandId, deviceId, service, requestedBy: employeeId }),
    fire: (i) => alertEscalationService.processHealthCheckResult({ ...i, skipDedupe: true }),
    audit: appendAudit,
    resolve: resolveClearedHealthCheckAlerts,
    now: () => new Date(),
  });
}

let tickTimer = null;
let ticking = false;

/** Start the 60 s sweep (errors logged and swallowed). Idempotent. */
export function startServiceAutoRestartTick() {
  if (tickTimer) return;
  tickTimer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      await runProduction();
    } catch (err) {
      console.error('Service auto-restart sweep failed:', err);
    } finally {
      ticking = false;
    }
  }, TICK_INTERVAL_MS);
  tickTimer.unref?.();
}

export function stopServiceAutoRestartTick() {
  if (tickTimer) clearInterval(tickTimer);
  tickTimer = null;
}
