import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import agentService, { ScheduledMaintenanceRun, ScheduledMaintenanceStatus } from '../../../services/agentService';

// Mirrors the server (scheduledMaintenanceService.js / maintenanceWindowService.js); the server stays authoritative.
export const MIN_LEAD_MS = 2 * 60 * 1000;
export const MAX_LEAD_MS = 90 * 24 * 60 * 60 * 1000;
export const REASON_MIN = 3;
export const REASON_MAX = 500;

interface Props {
  agentId: string;
  /** True when the host declared a dry run; only then is Preview offered. */
  dryRunSupported: boolean;
}

const BADGES: Record<ScheduledMaintenanceStatus, string> = {
  queued: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200',
  dispatched: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200',
  done: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200',
  failed: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  missed: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  cancelled: 'bg-gray-200 text-gray-800 dark:bg-gray-700 dark:text-gray-200',
};

const tzName = (d: Date) =>
  new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? '';

const formatLocal = (d: Date) => `${d.toLocaleString()} ${tzName(d)}`.trim();

const relative = (d: Date, now = Date.now()) => {
  const mins = Math.round((d.getTime() - now) / 60000);
  const abs = Math.abs(mins);
  const span = abs >= 1440 ? `${Math.round(abs / 1440)} d` : abs >= 60 ? `${Math.round(abs / 60)} h` : `${abs} min`;
  return mins >= 0 ? `in ${span}` : `${span} ago`;
};

/** Pure client-side check mirroring the server rules. Returns an error message or null. */
export function validateSchedule(runAt: Date | null, reason: string, now = Date.now()): string | null {
  if (!runAt || Number.isNaN(runAt.getTime())) return 'Pick a date and time.';
  if (runAt.getTime() < now) return 'That time is in the past.';
  if (runAt.getTime() < now + MIN_LEAD_MS) return 'Pick a time at least 2 minutes from now.';
  if (runAt.getTime() > now + MAX_LEAD_MS) return 'Pick a time within the next 90 days.';
  const note = reason.trim();
  if (note.length < REASON_MIN) return `Give a reason of at least ${REASON_MIN} characters.`;
  if (note.length > REASON_MAX) return `The reason may be at most ${REASON_MAX} characters.`;
  return null;
}

export const MaintenanceScheduleSection: React.FC<Props> = ({ agentId, dryRunSupported }) => {
  const [when, setWhen] = useState('');
  const [mode, setMode] = useState<'run' | 'preview'>('run');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState<ScheduledMaintenanceRun | null>(null);
  const [rows, setRows] = useState<ScheduledMaintenanceRun[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const resp = await agentService.listScheduledMaintenanceRuns(agentId);
      setRows(resp.success && Array.isArray(resp.data) ? resp.data : []);
    } catch {
      setRows([]);
    }
  }, [agentId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const runAt = when ? new Date(when) : null; // datetime-local is parsed as the viewer's local time
  const valid = runAt && !Number.isNaN(runAt.getTime()) ? runAt : null;
  const problem = validateSchedule(valid, reason);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    setShowErrors(true);
    setMessage(null);
    if (problem || !valid) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const resp = await agentService.scheduleMaintenanceRun(agentId, {
        run_at: valid.toISOString(),
        dry_run: dryRunSupported && mode === 'preview',
        reason: reason.trim(),
      });
      if (!resp.success) throw new Error(resp.message || 'The request was refused.');
      setMessage({ kind: 'ok', text: `Scheduled for ${formatLocal(valid)}.` });
      setWhen('');
      setReason('');
      setShowErrors(false);
      await refresh();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'The request failed.' });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const confirmCancel = async () => {
    const target = cancelling;
    setCancelling(null);
    if (!target || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage(null);
    try {
      const resp = await agentService.cancelScheduledMaintenanceRun(agentId, target.id);
      if (!resp.success) throw new Error(resp.message || 'The cancellation was refused.');
      setMessage({ kind: 'ok', text: 'Scheduled run cancelled.' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'The cancellation failed.' });
    } finally {
      inFlight.current = false;
      setSubmitting(false);
      await refresh();
    }
  };

  const button = 'px-4 py-2 min-h-[44px] text-sm rounded disabled:opacity-50 disabled:cursor-not-allowed';
  const secondary = `${button} border border-gray-300 dark:border-gray-600 ${themeClasses.text.primary}`;
  const primary = `${button} bg-blue-600 text-white hover:bg-blue-700`;
  const field = `w-full min-h-[44px] px-3 py-2 text-sm rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 ${themeClasses.text.primary}`;
  const shownProblem = showErrors ? problem : null;

  return (
    <div className="mt-6 border-t border-gray-200 dark:border-gray-700 pt-4 min-w-0" data-testid="maintenance-schedule">
      <h4 className={`text-sm font-semibold ${themeClasses.text.primary} mb-2 flex items-center`}>
        <CalendarClock className="w-4 h-4 mr-2 flex-shrink-0" />
        Schedule a run
      </h4>
      <form onSubmit={submit} className="space-y-3" noValidate>
        <div>
          <label htmlFor="maint-sched-when" className={`block text-xs mb-1 ${themeClasses.text.secondary}`}>Date and time (your local time)</label>
          <input id="maint-sched-when" type="datetime-local" className={field} value={when} onChange={(e) => setWhen(e.target.value)} />
          {valid && <p className={`mt-1 text-xs ${themeClasses.text.muted}`}>Runs at {formatLocal(valid)}.</p>}
        </div>
        {dryRunSupported && (
          <fieldset className="flex flex-wrap gap-4">
            <legend className="sr-only">What to schedule</legend>
            <label className={`flex items-center gap-2 min-h-[44px] text-sm ${themeClasses.text.primary}`}>
              <input type="radio" name="maint-sched-mode" checked={mode === 'run'} onChange={() => setMode('run')} /> Run
            </label>
            <label className={`flex items-center gap-2 min-h-[44px] text-sm ${themeClasses.text.primary}`}>
              <input type="radio" name="maint-sched-mode" checked={mode === 'preview'} onChange={() => setMode('preview')} /> Preview
            </label>
          </fieldset>
        )}
        <div>
          <label htmlFor="maint-sched-reason" className={`block text-xs mb-1 ${themeClasses.text.secondary}`}>Reason</label>
          <textarea id="maint-sched-reason" rows={2} className={field} value={reason} onChange={(e) => setReason(e.target.value)} />
          <p className={`mt-1 text-xs ${reason.trim().length > REASON_MAX ? 'text-red-600 dark:text-red-400' : themeClasses.text.muted}`} data-testid="reason-counter">
            {reason.trim().length}/{REASON_MAX}
          </p>
        </div>
        {shownProblem && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{shownProblem}</p>}
        <button type="submit" className={primary} disabled={submitting}>Schedule</button>
      </form>
      <p className={`mt-3 text-xs ${themeClasses.text.muted}`}>
        A scheduled run mutes alerts for the planned window. A run that cannot start within 30 minutes of its time is
        marked missed and is not retried. Failures raise an alert.
      </p>
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`mt-2 text-sm break-words ${message.kind === 'error' ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}
        >
          {message.text}
        </p>
      )}

      <h4 className={`text-sm font-semibold ${themeClasses.text.primary} mt-4 mb-2`}>Scheduled runs</h4>
      {rows.length === 0 ? (
        <p className={`text-xs ${themeClasses.text.muted}`}>No scheduled runs.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => {
            const at = new Date(row.run_at);
            const okDate = !Number.isNaN(at.getTime());
            return (
              <li key={row.id} data-testid="scheduled-run" className="rounded border border-gray-200 dark:border-gray-700 p-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`text-xs ${themeClasses.text.secondary} break-words`}>
                    {okDate ? `${formatLocal(at)} (${relative(at)})` : 'Unknown time'}{' · '}{row.dry_run ? 'preview' : 'run'}
                  </span>
                  <span className={`px-2 py-0.5 text-xs rounded font-medium ${BADGES[row.status] ?? BADGES.cancelled}`} data-testid="status-badge">
                    {String(row.status)}
                  </span>
                </div>
                {row.reason && <p className={`text-xs ${themeClasses.text.secondary} break-words`}>{row.reason}</p>}
                {(row.status === 'failed' || row.status === 'missed') && row.outcome_note && (
                  <p className="text-xs text-red-600 dark:text-red-400 break-words">{row.outcome_note}</p>
                )}
                {row.status === 'queued' && (
                  <button type="button" className={`${secondary} mt-2`} disabled={submitting} onClick={() => setCancelling(row)}>
                    Cancel
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {cancelling && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="maint-sched-cancel" className={`${themeClasses.bg.card} rounded-lg p-4 sm:p-6 w-full max-w-md max-h-full overflow-y-auto`}>
            <h4 id="maint-sched-cancel" className={`text-base font-semibold ${themeClasses.text.primary} mb-2`}>Cancel this scheduled run?</h4>
            <p className={`text-sm ${themeClasses.text.secondary}`}>It will not be started, and its alert mute is removed.</p>
            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <button type="button" className={secondary} onClick={() => setCancelling(null)}>Keep it</button>
              <button type="button" className={primary} onClick={confirmCancel}>Cancel run</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MaintenanceScheduleSection;
