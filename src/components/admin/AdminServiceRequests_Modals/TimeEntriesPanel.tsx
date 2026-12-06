import React, { useCallback, useEffect, useState } from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { usePermission } from '../../../hooks/usePermission';
import { adminService } from '../../../services/adminService';
import { formatPacific, pacificLocalInputToUtcIso, toPacificLocalInput } from '../../../utils/pacificTime';

export const TIME_ENTRIES_PERMISSION = 'modify.service_request_time_entries.enable';
const MIN_REASON = 3; // mirrors backend validateReason
const MAX_REASON = 500;

interface TimeEntry {
  id: string;
  start: string;
  end: string | null;
  minutes: number | null;
  isManual: boolean;
  reason?: string | null;
  technicianName?: string;
}

type Mode = { kind: 'add' } | { kind: 'edit'; id: string } | { kind: 'delete'; id: string };

export const formatMinutes = (m: number): string => {
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h > 0 ? `${h}h ${r}m` : `${r}m`;
};

interface Props {
  requestId: string;
  /** Called after a successful add/edit/delete (e.g. so the parent reloads the estimate). */
  onChanged?: () => void;
  /** An invoice already exists: entries are read-only. */
  locked?: boolean;
}

/** Manual add/edit/delete of time entries. Times are entered and shown as Pacific wall clock. */
const TimeEntriesPanel: React.FC<Props> = ({ requestId, onChanged, locked = false }) => {
  const { checkPermission } = usePermission();
  const allowed = checkPermission(TIME_ENTRIES_PERMISSION);
  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [mode, setMode] = useState<Mode>({ kind: 'add' });
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await adminService.getServiceRequestTimeEntries(requestId);
      setEntries(Array.isArray(data?.entries) ? data.entries : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load time entries');
    }
  }, [requestId]);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  if (!allowed) return null;

  const reset = () => { setMode({ kind: 'add' }); setStart(''); setEnd(''); setReason(''); setError(null); };

  const startEdit = (e: TimeEntry) => {
    setMode({ kind: 'edit', id: e.id });
    setStart(toPacificLocalInput(e.start));
    setEnd(e.end ? toPacificLocalInput(e.end) : '');
    setReason('');
    setError(null);
  };

  const startDelete = (e: TimeEntry) => { setMode({ kind: 'delete', id: e.id }); setReason(''); setError(null); };

  const submit = async () => {
    const cleanReason = reason.trim();
    if (cleanReason.length < MIN_REASON || cleanReason.length > MAX_REASON) {
      setError(`Reason is required (${MIN_REASON}-${MAX_REASON} characters)`);
      return;
    }
    let startIso = '';
    let endIso = '';
    if (mode.kind !== 'delete') {
      const s = pacificLocalInputToUtcIso(start);
      const e = pacificLocalInputToUtcIso(end);
      if (!s || !e) {
        setError(!start || !end
          ? 'Enter a start and an end time'
          : 'That time does not exist or is invalid (daylight saving change); pick another time');
        return;
      }
      if (new Date(e).getTime() <= new Date(s).getTime()) { setError('End must be after start'); return; }
      startIso = s;
      endIso = e;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode.kind === 'add') await adminService.addServiceRequestTimeEntry(requestId, { start: startIso, end: endIso, reason: cleanReason });
      else if (mode.kind === 'edit') await adminService.updateServiceRequestTimeEntry(requestId, mode.id, { start: startIso, end: endIso, reason: cleanReason });
      else await adminService.deleteServiceRequestTimeEntry(requestId, mode.id, cleanReason);
      reset();
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update time entries');
    } finally {
      setBusy(false);
    }
  };

  const submitLabel = mode.kind === 'add' ? 'Add time' : mode.kind === 'edit' ? 'Save changes' : 'Confirm delete';
  const inputCls = `w-full px-3 py-2 rounded-lg border ${themeClasses.input}`;

  return (
    <div className={`my-4 p-4 rounded-lg border ${themeClasses.border.primary} ${themeClasses.bg.secondary}`} data-testid="time-entries-panel">
      <h4 className={`text-sm font-semibold ${themeClasses.text.primary} mb-1`}>Time entries</h4>
      <p className={`text-xs ${themeClasses.text.muted} mb-3`}>
        Times are Pacific. Billing uses these entries, so correct a forgotten Start/Stop here before the invoice is generated.
      </p>

      {entries.length === 0 ? (
        <p className={`text-xs ${themeClasses.text.secondary} mb-3`}>No time recorded yet.</p>
      ) : (
        <ul className="space-y-2 mb-3">
          {entries.map(e => (
            <li key={e.id} className={`text-sm ${themeClasses.text.secondary} p-2 rounded border ${themeClasses.border.primary}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span>{formatPacific(e.start)} &ndash; {e.end ? formatPacific(e.end) : 'running'}</span>
                <span className={themeClasses.text.primary}>{e.minutes != null ? formatMinutes(e.minutes) : ''}</span>
                {e.isManual && (
                  <span className="px-2 py-0.5 text-xs rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">Manual</span>
                )}
                {e.technicianName ? <span className={`text-xs ${themeClasses.text.muted}`}>{e.technicianName}</span> : null}
              </div>
              {e.reason ? <div className={`text-xs ${themeClasses.text.muted} mt-1`}>{e.reason}</div> : null}
              {!locked && e.end && (
                <div className="flex gap-2 mt-2">
                  <button type="button" disabled={busy} onClick={() => startEdit(e)}
                    className={`px-3 py-1 text-xs rounded-lg ${themeClasses.button.secondary} disabled:opacity-50`}>Edit</button>
                  <button type="button" disabled={busy} onClick={() => startDelete(e)}
                    className={`px-3 py-1 text-xs rounded-lg ${themeClasses.button.danger} disabled:opacity-50`}>Delete</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {locked ? (
        <p className={`text-xs ${themeClasses.text.muted}`}>
          An invoice already exists for this request; time entries can no longer be changed.
        </p>
      ) : (
        <div>
          <p className={`text-sm font-medium ${themeClasses.text.primary} mb-2`}>
            {mode.kind === 'add' ? 'Add time' : mode.kind === 'edit' ? 'Edit entry' : 'Delete entry'}
          </p>
          {mode.kind !== 'delete' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
              <div>
                <label htmlFor="te-start" className={`block text-xs ${themeClasses.text.secondary} mb-1`}>Start (Pacific time)</label>
                <input id="te-start" type="datetime-local" value={start} disabled={busy}
                  onChange={ev => setStart(ev.target.value)} className={inputCls} />
              </div>
              <div>
                <label htmlFor="te-end" className={`block text-xs ${themeClasses.text.secondary} mb-1`}>End (Pacific time)</label>
                <input id="te-end" type="datetime-local" value={end} disabled={busy}
                  onChange={ev => setEnd(ev.target.value)} className={inputCls} />
              </div>
            </div>
          )}
          <label htmlFor="te-reason" className={`block text-xs ${themeClasses.text.secondary} mb-1`}>
            Reason (required) <span className="text-red-500">*</span>
          </label>
          <textarea id="te-reason" value={reason} rows={2} maxLength={MAX_REASON} disabled={busy}
            onChange={ev => setReason(ev.target.value)}
            className={`${inputCls} resize-none mb-3`} />
          {error && <div role="alert" className="mb-3 text-xs text-red-600 dark:text-red-400">{error}</div>}
          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" onClick={() => void submit()} disabled={busy}
              className={`px-4 py-2 rounded-lg text-sm disabled:opacity-50 ${mode.kind === 'delete' ? themeClasses.button.danger : themeClasses.button.primary}`}>
              {submitLabel}
            </button>
            {mode.kind !== 'add' && (
              <button type="button" onClick={reset} disabled={busy}
                className={`px-4 py-2 rounded-lg text-sm ${themeClasses.button.secondary} disabled:opacity-50`}>Cancel</button>
            )}
          </div>
        </div>
      )}
      {locked && error && <div role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</div>}
    </div>
  );
};

export default TimeEntriesPanel;
