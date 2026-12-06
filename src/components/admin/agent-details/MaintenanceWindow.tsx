import React, { useCallback, useEffect, useState } from 'react';
import { Wrench } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { usePermission } from '../../../hooks/usePermission';
import { maintenanceWindowService, MaintenanceWindow as Win } from '../../../services/maintenanceWindowService';

interface Props { agentId: string }

export const REASON_MAX = 500;

/** 'active' if now is within [start, end), else 'upcoming'. */
export function windowState(w: { starts_at: string; ends_at: string }, now: number = Date.now()): 'active' | 'upcoming' {
  return Date.parse(w.starts_at) <= now && now < Date.parse(w.ends_at) ? 'active' : 'upcoming';
}

export const MaintenanceWindow: React.FC<Props> = ({ agentId }) => {
  const { checkPermission } = usePermission();
  const canView = checkPermission('view.maintenance_windows.enable');
  const canManage = checkPermission('manage.maintenance_windows.enable');
  const [windows, setWindows] = useState<Win[]>([]);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setWindows(await maintenanceWindowService.list(agentId)); }
    catch { setError('Could not load maintenance windows'); }
  }, [agentId]);

  useEffect(() => { if (canView) void load(); }, [canView, load]);

  if (!canView) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const s = Date.parse(startsAt); const en = Date.parse(endsAt);
    if (Number.isNaN(s) || Number.isNaN(en) || en <= s) { setError('End must be after start'); return; }
    if (reason.trim().length < 3) { setError('Please give a reason (at least 3 characters)'); return; }
    setBusy(true);
    try {
      await maintenanceWindowService.create({
        agent_device_id: agentId,
        starts_at: new Date(s).toISOString(),
        ends_at: new Date(en).toISOString(),
        reason: reason.trim(),
      });
      setStartsAt(''); setEndsAt(''); setReason('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not schedule window');
    } finally { setBusy(false); }
  };

  const cancel = async (id: string) => {
    setError(null);
    try { await maintenanceWindowService.cancel(id); await load(); }
    catch { setError('Could not cancel window'); }
  };

  const inputCls = `w-full px-3 py-2 rounded border text-sm ${themeClasses.bg.card} ${themeClasses.text.primary} border-gray-300 dark:border-gray-600`;

  return (
    <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 sm:p-6`}>
      <h3 className={`text-lg font-semibold ${themeClasses.text.primary} mb-2 flex items-center`}>
        <Wrench className="w-5 h-5 mr-2" />
        Maintenance
      </h3>
      <p className={`text-sm ${themeClasses.text.secondary} mb-4`}>
        Alerts raised during a window are recorded but not sent.
      </p>

      {windows.length === 0 ? (
        <p className={`text-sm ${themeClasses.text.muted}`} data-testid="mw-empty">No upcoming maintenance windows.</p>
      ) : (
        <ul className="space-y-2 mb-4">
          {windows.map(w => {
            const state = windowState(w);
            return (
              <li key={w.id} data-testid="mw-item" className="flex flex-col sm:flex-row sm:items-center gap-2 text-sm">
                <span
                  data-testid="mw-state"
                  className={`self-start px-2 py-0.5 rounded-full text-xs font-semibold ${state === 'active'
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                    : 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300'}`}
                >
                  {state === 'active' ? 'Active' : 'Upcoming'}
                </span>
                <span className={`${themeClasses.text.primary} break-words flex-1`}>
                  {new Date(w.starts_at).toLocaleString()} – {new Date(w.ends_at).toLocaleString()}: {w.reason}
                </span>
                {canManage && (
                  <button type="button" onClick={() => cancel(w.id)}
                    className="self-start px-2 py-1 rounded text-xs bg-red-600 text-white hover:bg-red-700">
                    Cancel
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canManage && (
        <form onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className={`text-sm ${themeClasses.text.secondary}`}>Starts
            <input type="datetime-local" aria-label="Starts" className={inputCls} value={startsAt} onChange={e => setStartsAt(e.target.value)} required />
          </label>
          <label className={`text-sm ${themeClasses.text.secondary}`}>Ends
            <input type="datetime-local" aria-label="Ends" className={inputCls} value={endsAt} onChange={e => setEndsAt(e.target.value)} required />
          </label>
          <label className={`text-sm sm:col-span-2 ${themeClasses.text.secondary}`}>Reason
            <input type="text" aria-label="Reason" className={inputCls} value={reason} maxLength={REASON_MAX} onChange={e => setReason(e.target.value)} required />
          </label>
          <button type="submit" disabled={busy}
            className="sm:col-span-2 px-4 py-2 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 text-sm">
            Schedule maintenance
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
};
