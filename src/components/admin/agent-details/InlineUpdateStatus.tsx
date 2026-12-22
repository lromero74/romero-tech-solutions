import React from 'react';
import { CheckCircle2, AlertCircle, Loader2, X } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import type { InFlightUpdate } from './useInFlightUpdates';

/**
 * Non-blocking inline status for in-flight package updates. Lives inside
 * the PackageManagerStatus / OSPatchStatus card (never a fixed overlay)
 * so the admin keeps full use of the dashboard while an update runs.
 */
export const InlineUpdateStatus: React.FC<{
  updates: InFlightUpdate[];
  onDismiss: (commandId: string) => void;
}> = ({ updates, onDismiss }) => {
  if (updates.length === 0) return null;
  return (
    <div className="mt-3 space-y-2" aria-live="polite">
      {updates.map(u => {
        const pct = u.progress ? Math.max(0, Math.min(100, u.progress.percent || 0)) : null;
        const phase = u.progress?.phase;
        const phaseLabel = phase === 'download' ? 'Downloading'
          : phase === 'install' ? 'Installing'
          : phase === 'reboot' ? 'Rebooting'
          : u.status === 'queued' ? 'Queued'
          : u.status === 'running' ? 'Working'
          : u.status === 'completed' ? 'Done'
          : u.status === 'partial' ? 'Partial' : 'Failed';
        const target = u.packages.length > 0
          ? (u.packages.length === 1 ? u.packages[0] : `${u.packages.length} packages`)
          : `all ${u.manager} packages`;
        const itemNote = u.progress && u.progress.total > 0 && u.progress.current_index >= 0
          ? `update ${u.progress.current_index + 1} of ${u.progress.total}`
          : null;
        const done = u.status === 'completed' || u.status === 'partial' || u.status === 'failed';
        return (
          <div
            key={u.commandId}
            className="p-3 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-900/10">
            <div className="flex items-center gap-2 min-w-0">
              {u.status === 'completed'
                ? <CheckCircle2 className="w-4 h-4 text-green-500 flex-shrink-0" />
                : u.status === 'failed'
                ? <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
                : u.status === 'partial'
                ? <AlertCircle className="w-4 h-4 text-yellow-500 flex-shrink-0" />
                : <Loader2 className="w-4 h-4 animate-spin text-blue-500 flex-shrink-0" />}
              <div className="flex-1 min-w-0">
                <div className={`text-xs font-medium truncate ${themeClasses.text.primary}`}>
                  {phaseLabel}{itemNote ? ` (${itemNote})` : ''} — {target}
                </div>
                {(u.progress?.message || u.progress?.package) && !done && (
                  <div className={`text-xs truncate ${themeClasses.text.secondary}`} title={u.progress.message || u.progress.package}>
                    {u.progress.package ? `${u.progress.package} — ` : ''}{u.progress.message || ''}
                  </div>
                )}
                {done && (
                  <div className={`text-xs truncate ${themeClasses.text.secondary}`}>
                    {u.status === 'completed' && 'Update finished.'}
                    {u.status === 'partial' && 'Finished with some failures — see command history.'}
                    {u.status === 'failed' && (u.error || 'Update failed — see command history.')}
                  </div>
                )}
              </div>
              {pct !== null && !done && (
                <div className={`text-xs font-mono flex-shrink-0 ${themeClasses.text.secondary}`}>{pct}%</div>
              )}
              {done && (
                <button
                  onClick={() => onDismiss(u.commandId)}
                  className={`p-1 flex-shrink-0 ${themeClasses.text.secondary} hover:opacity-70`}
                  aria-label="Dismiss update status">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            {pct !== null && !done && (
              <div className="mt-2 w-full h-1.5 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-all duration-500 ease-out"
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
            {!u.progress && !done && (
              <div className={`mt-1 text-xs ${themeClasses.text.muted}`}>
                Waiting for the agent to pick it up. You can keep using the dashboard.
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
