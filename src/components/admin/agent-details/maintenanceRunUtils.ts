/**
 * Pure helpers for the host maintenance window card. A run is an agent_commands row of type
 * run_maintenance_window; the agent's result JSON arrives in its `stdout` column.
 */

export const MAINTENANCE_COMMAND = 'run_maintenance_window';
export const RECENT_RUNS = 5;
const LOG_TAIL_MAX_CHARS = 4000;
const ACTIVE_STATUSES = ['pending', 'delivered', 'executing'];

export interface MaintenanceRun {
  id: string;
  status: string;
  dryRun: boolean;
  awaitingApproval: boolean;
  requestedBy: string | null;
  startedAt: string | null;
  durationSeconds: number | null;
  exitCode: number | null;
  timedOut: boolean;
  logTail: string;
  error: string | null;
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Every maintenance run among the device's commands, newest first. */
export function maintenanceRuns(commands: readonly unknown[]): MaintenanceRun[] {
  return commands
    .map((c) => asObject(c))
    .filter((c) => c.command_type === MAINTENANCE_COMMAND)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map((c) => {
      const result = asObject(c.stdout);
      return {
        id: String(c.id),
        status: String(c.status),
        dryRun: asObject(c.command_params).dry_run === true,
        awaitingApproval: c.status === 'pending' && c.approval_required === true && !c.approved_by,
        requestedBy: text(c.requested_by),
        startedAt: text(result.started_at) ?? text(c.created_at),
        durationSeconds: num(result.duration_s),
        exitCode: num(result.exit_code),
        timedOut: result.timed_out === true,
        logTail: (text(result.log_tail) ?? '').slice(-LOG_TAIL_MAX_CHARS),
        error: text(c.error_message),
      };
    });
}

export const isRunActive = (run: MaintenanceRun): boolean => ACTIVE_STATUSES.includes(run.status);

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
