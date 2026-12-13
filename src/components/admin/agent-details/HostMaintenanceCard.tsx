import React, { useMemo, useState } from 'react';
import { Wrench } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { useEnhancedAuth } from '../../../contexts/EnhancedAuthContext';
import { usePermission } from '../../../hooks/usePermission';
import agentService, { AgentCommand, AgentDevice } from '../../../services/agentService';
import { HOST_MAINTENANCE_CARD_ID } from './MaintenanceWindowPointer';
import MaintenanceScheduleSection from './MaintenanceScheduleSection';
import { maintenanceRuns, isRunActive, formatDuration, RECENT_RUNS } from './maintenanceRunUtils';

interface Props {
  agentId: string;
  agent?: AgentDevice | null;
  commands: AgentCommand[];
  /** Re-reads the device's commands so a new run shows up. */
  onCommandsChanged?: () => void;
}

const REFUSALS: Record<string, string> = {
  MAINTENANCE_WINDOW_UNAVAILABLE: 'This device no longer reports a maintenance window. Check the host configuration.',
  MAINTENANCE_WINDOW_BUSY: 'A maintenance run is already waiting or running on this device.',
};

/**
 * Host maintenance window (staff-only). The host owner declares the procedure locally on the
 * device; the dashboard can only ask for it to be previewed or run. Shown only when the device
 * reports one. Output from the host is rendered as plain text.
 *
 * Not to be confused with <MaintenanceWindow>, which only mutes alerts.
 */
export const HostMaintenanceCard: React.FC<Props> = ({ agentId, agent, commands, onCommandsChanged }) => {
  const { checkPermission } = usePermission();
  const canExecute = checkPermission('execute.maintenance_window.enable');
  const { authUser } = useEnhancedAuth();
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const runs = useMemo(() => maintenanceRuns(commands), [commands]);

  if (agent?.maintenanceWindowAvailable !== true) return null;

  const needsApproval = agent.maintenanceWindowRequiresApproval === true;
  const blocked = !canExecute || sending || runs.some(isRunActive);

  const send = async (dryRun: boolean) => {
    setConfirming(false);
    if (blocked) return;
    setSending(true);
    setMessage(null);
    try {
      const resp = await agentService.runMaintenanceWindow(agentId, { dryRun });
      if (!resp.success) throw new Error(resp.message || 'The request was refused.');
      setMessage({
        kind: 'ok',
        text: needsApproval
          ? 'Request recorded. It waits for approval from a second person.'
          : 'Request sent. Results appear when the host reports back.',
      });
      onCommandsChanged?.();
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      setMessage({
        kind: 'error',
        text: REFUSALS[code] ?? (err instanceof Error ? err.message : 'The request failed.'),
      });
    } finally {
      setSending(false);
    }
  };

  const decide = async (commandId: string, decision: 'approve' | 'reject') => {
    if (!canExecute || sending) return;
    setSending(true);
    setMessage(null);
    try {
      const resp = await agentService.decideCommandApproval(agentId, commandId, decision);
      if (!resp.success) throw new Error(resp.message || 'The decision was refused.');
      setMessage({ kind: 'ok', text: decision === 'approve' ? 'Run approved.' : 'Run rejected.' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'The decision failed.' });
    } finally {
      setSending(false);
      onCommandsChanged?.();
    }
  };

  const approvers = agent.maintenanceWindowEligibleApprovers;

  const button = 'px-4 py-2 min-h-[40px] text-sm rounded disabled:opacity-50 disabled:cursor-not-allowed';
  const secondary = `${button} border border-gray-300 dark:border-gray-600 ${themeClasses.text.primary}`;
  const primary = `${button} bg-blue-600 text-white hover:bg-blue-700`;

  return (
    <div id={HOST_MAINTENANCE_CARD_ID} className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 sm:p-6 min-w-0`}>
      <h3 className={`text-lg font-semibold ${themeClasses.text.primary} mb-1 flex items-center`}>
        <Wrench className="w-5 h-5 mr-2 flex-shrink-0" />
        Maintenance window
      </h3>
      <p className={`text-xs ${themeClasses.text.muted} mb-3`}>
        Runs the update procedure this host&apos;s owner declared on the device.
        {!canExecute && ' You do not have permission to start it.'}
      </p>
      {needsApproval && (
        <p className="text-xs mb-3 p-2 rounded bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-200" role="note">
          This host needs approval from a second person before a request runs.
          {typeof approvers === 'number' && approvers < 2 &&
            ' Fewer than two employees can approve, so a request may wait until it expires.'}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {agent.maintenanceWindowDryRun === true && (
          <button type="button" className={secondary} disabled={blocked} onClick={() => send(true)}>
            Preview
          </button>
        )}
        <button type="button" className={primary} disabled={blocked} onClick={() => { setMessage(null); setConfirming(true); }}>
          Run
        </button>
        {onCommandsChanged && (
          <button type="button" className={`${secondary} ml-auto`} onClick={onCommandsChanged}>
            Refresh
          </button>
        )}
      </div>
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`mt-2 text-sm break-words ${message.kind === 'error' ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}
        >
          {message.text}
        </p>
      )}

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="host-maintenance-confirm" className={`${themeClasses.bg.card} rounded-lg p-4 sm:p-6 w-full max-w-md max-h-full overflow-y-auto`}>
            <h4 id="host-maintenance-confirm" className={`text-base font-semibold ${themeClasses.text.primary} mb-2`}>
              Run maintenance on this host?
            </h4>
            <p className={`text-sm ${themeClasses.text.secondary}`}>
              The host owner declared this procedure locally; the dashboard does not know what it does.
              Services on this host may go offline for a while. Results appear when the host returns.
              {needsApproval && ' It will not start until a second person approves it.'}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <button type="button" className={secondary} onClick={() => setConfirming(false)}>Cancel</button>
              <button type="button" className={primary} disabled={blocked} onClick={() => send(false)}>Run maintenance</button>
            </div>
          </div>
        </div>
      )}

      {canExecute && <MaintenanceScheduleSection agentId={agentId} dryRunSupported={agent.maintenanceWindowDryRun === true} />}

      {runs.length > 0 && (
        <div className="mt-4 min-w-0">
          <h4 className={`text-sm font-semibold ${themeClasses.text.primary} mb-2`}>Recent runs</h4>
          <ul className="space-y-2">
            {runs.slice(0, RECENT_RUNS).map((run) => (
              <li key={run.id} data-testid="maintenance-run" className="rounded border border-gray-200 dark:border-gray-700 p-2 min-w-0">
                <p className={`text-xs ${themeClasses.text.secondary} break-words`}>
                  {run.startedAt ? new Date(run.startedAt).toLocaleString() : 'Unknown start'}
                  {' · '}{run.dryRun ? 'preview' : 'run'}
                  {' · '}{run.awaitingApproval ? 'awaiting approval' : run.status}
                  {run.durationSeconds !== null && ` · ${formatDuration(run.durationSeconds)}`}
                  {run.exitCode !== null && ` · exit ${run.exitCode}`}
                  {run.timedOut && ' · timed out'}
                </p>
                {run.awaitingApproval && run.requestedBy === authUser?.id && (
                  <p className={`text-xs ${themeClasses.text.muted}`}>Waiting for another person to approve your request.</p>
                )}
                {run.awaitingApproval && canExecute && run.requestedBy !== authUser?.id && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className={primary} disabled={sending} onClick={() => decide(run.id, 'approve')}>Approve</button>
                    <button type="button" className={secondary} disabled={sending} onClick={() => decide(run.id, 'reject')}>Reject</button>
                  </div>
                )}
                {run.error && <p className="text-xs text-red-600 dark:text-red-400 break-words">{run.error}</p>}
                {run.logTail && (
                  <details className="mt-1">
                    <summary className={`cursor-pointer text-xs ${themeClasses.text.muted}`}>Log tail</summary>
                    <pre className={`mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs ${themeClasses.text.secondary}`}>{run.logTail}</pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export default HostMaintenanceCard;
