import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2 } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { usePermission } from '../../../hooks/usePermission';
import { agentService, AgentCommand, AgentDevice } from '../../../services/agentService';
import { websocketService } from '../../../services/websocketService';
import {
  RemediationId,
  getRemediation,
  hasPendingCommand,
  isAgentReachable,
  normalizeOs,
  resolveSupport,
} from './remediationRegistry';

const POLL_MS = 5000;
const POLL_MAX = 36; // ~3 minutes, then stop and tell the operator to check the Commands tab

interface RemediationButtonProps {
  id: RemediationId;
  agent: AgentDevice | null | undefined;
  /** Recent commands (already loaded by AgentDetails) used to detect an identical pending command. */
  commands?: AgentCommand[];
  /** Explicit client-view flag from AgentDetails. Controls are never shown to clients. */
  isClient?: boolean;
  /** Called after a command is queued and again when its result arrives, so the page can refresh. */
  onChanged?: () => void;
  /** Muted text shown when the OS cannot perform this action remotely (omit for no hint). */
  unsupportedHint?: string;
  /** 'panel' = outlined colored button for the Security Actions panel; 'inline' = compact next to a finding. */
  variant?: 'inline' | 'panel';
}

type Phase = 'idle' | 'confirm' | 'submitting' | 'queued' | 'done' | 'failed';

const riskBadge: Record<string, string> = {
  low: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-200',
  medium: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-200',
  high: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-200',
};

const panelColor: Record<string, string> = {
  low: 'border-green-300 text-green-700 hover:bg-green-50 dark:border-green-700 dark:text-green-300 dark:hover:bg-green-900/20',
  medium: 'border-green-300 text-green-700 hover:bg-green-50 dark:border-green-700 dark:text-green-300 dark:hover:bg-green-900/20',
  high: 'border-yellow-300 text-yellow-700 hover:bg-yellow-50 dark:border-yellow-700 dark:text-yellow-300 dark:hover:bg-yellow-900/20',
};

const Muted: React.FC<{ children: React.ReactNode; testId?: string }> = ({ children, testId }) => (
  <span data-testid={testId} className={`text-xs ${themeClasses.text.muted}`}>{children}</span>
);

export const RemediationButton: React.FC<RemediationButtonProps> = ({
  id, agent, commands, isClient, onChanged, unsupportedHint, variant = 'inline',
}) => {
  const entry = getRemediation(id);
  const { checkPermission } = usePermission();
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState<string>('');
  const submittingRef = useRef(false);
  const commandIdRef = useRef<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const finish = useCallback((ok: boolean, text: string) => {
    commandIdRef.current = null;
    setPhase(ok ? 'done' : 'failed');
    setMessage(text);
    onChangedRef.current?.();
  }, []);

  // Result tracking: websocket (instant) + polling fallback, only while a command is queued.
  useEffect(() => {
    if (phase !== 'queued' || !commandIdRef.current || !agent?.id) return undefined;
    const cid = commandIdRef.current;
    const agentId = agent.id;
    let polls = 0;
    let stopped = false;

    const unsub = websocketService.onAgentCommandCompleted((u) => {
      if (stopped || u.command_id !== cid) return;
      stopped = true;
      if (u.status === 'failed') finish(false, u.error || 'The device reported that the action failed.');
      else finish(true, `${entry.label} completed. The new state shows after the device's next check-in.`);
    });

    const timer = setInterval(async () => {
      if (stopped) return;
      polls += 1;
      try {
        const resp = await agentService.getAgentCommands(agentId);
        const cmd = resp.success ? resp.data?.commands.find((c) => c.id === cid) : undefined;
        if (cmd && (cmd.status === 'completed' || cmd.status === 'completed_with_failures' || cmd.status === 'failed')) {
          stopped = true;
          if (cmd.status === 'failed') finish(false, cmd.error_message || 'The device reported that the action failed.');
          else finish(true, `${entry.label} completed. The new state shows after the device's next check-in.`);
          return;
        }
      } catch { /* transient; keep polling */ }
      if (polls >= POLL_MAX && !stopped) {
        stopped = true;
        finish(false, 'No result yet. Check the Commands tab for the outcome.');
      }
    }, POLL_MS);

    return () => { stopped = true; clearInterval(timer); unsub(); };
  }, [phase, agent?.id, entry.label, finish]);

  // Focus trap + Escape while the confirmation dialog is open.
  useEffect(() => {
    if (phase !== 'confirm' && phase !== 'submitting') return undefined;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submittingRef.current) {
        e.stopPropagation();
        setPhase('idle');
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const f = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled])'));
        if (f.length === 0) { e.preventDefault(); return; }
        const first = f[0];
        const last = f[f.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey && (active === first || !dialogRef.current.contains(active))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (active === last || !dialogRef.current.contains(active))) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [phase]);

  // Return focus to the opener only after the dialog was dismissed (never on first mount).
  const prevPhaseRef = useRef<Phase>('idle');
  useEffect(() => {
    if (phase === 'idle' && prevPhaseRef.current === 'confirm') openerRef.current?.focus?.();
    prevPhaseRef.current = phase;
  }, [phase]);

  // Visibility rules: staff only, permission, OS/version support, agent online, nothing identical pending.
  if (isClient === true || !agent?.id) return null;
  if (!checkPermission(entry.permission)) return null;
  const support = resolveSupport(id, agent);
  if (support === 'os_unsupported') {
    return unsupportedHint ? <Muted testId="remediation-unsupported">{unsupportedHint}</Muted> : null;
  }
  if (support === 'agent_too_old') {
    return <Muted testId="remediation-agent-too-old">Needs a newer agent</Muted>;
  }

  const inFlight = phase === 'queued' || phase === 'submitting';
  if (!inFlight && phase !== 'done' && phase !== 'failed') {
    if (!isAgentReachable(agent)) return <Muted testId="remediation-offline">Device offline</Muted>;
    if (hasPendingCommand(id, commands)) return <Muted testId="remediation-pending">Already queued</Muted>;
  }

  const os = normalizeOs(agent.os_type);
  const deviceName = agent.device_name || 'this device';

  const confirm = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setPhase('submitting');
    try {
      const resp = await agentService.requestSecurityAction(agent.id, { capability: entry.capability, action: entry.action });
      if (resp.success === true && resp.data?.command_id) {
        commandIdRef.current = resp.data.command_id;
        setMessage(`Queued (command ${String(resp.data.command_id).slice(0, 8)}). Waiting for the device...`);
        setPhase('queued');
        onChangedRef.current?.();
      } else {
        setMessage(resp.message || 'Failed to queue the action.');
        setPhase('failed');
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Network error queuing the action.');
      setPhase('failed');
    } finally {
      submittingRef.current = false;
    }
  };

  const btnClass = variant === 'panel'
    ? `px-3 py-1.5 text-sm rounded border ${panelColor[entry.risk]} disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5`
    : 'px-2 py-1 text-xs rounded border border-blue-400 text-blue-700 hover:bg-blue-50 dark:border-blue-600 dark:text-blue-300 dark:hover:bg-blue-900/20 disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1';

  const dialog = (phase === 'confirm' || phase === 'submitting') && typeof document !== 'undefined'
    ? createPortal(
      <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-gray-900/60">
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={`remediation-title-${id}`}
          className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 sm:p-5 w-full max-w-md max-h-[90vh] overflow-y-auto break-words`}
        >
          <h3 id={`remediation-title-${id}`} className={`text-lg font-semibold ${themeClasses.text.primary} mb-2`}>
            {entry.label}?
          </h3>
          <p className={`text-sm ${themeClasses.text.primary} mb-3`}>{entry.describe(deviceName, os)}</p>
          <p className={`text-sm ${themeClasses.text.secondary} mb-4`}>
            <span className={`inline-block mr-2 px-2 py-0.5 rounded text-xs font-medium ${riskBadge[entry.risk]}`}>
              {entry.risk.toUpperCase()} RISK
            </span>
            {entry.riskNote(os)}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              ref={cancelRef}
              type="button"
              onClick={() => setPhase('idle')}
              disabled={phase === 'submitting'}
              className={`px-3 py-2 min-h-[40px] text-sm rounded border ${themeClasses.border.primary} ${themeClasses.text.primary} disabled:opacity-50`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirm}
              disabled={phase === 'submitting'}
              className="px-3 py-2 min-h-[40px] text-sm rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1.5"
            >
              {phase === 'submitting' && <Loader2 className="w-3 h-3 animate-spin" />}
              Confirm
            </button>
          </div>
        </div>
      </div>,
      document.body
    )
    : null;

  return (
    <span className="inline-flex flex-col items-start gap-1 max-w-full min-w-0 break-words" data-testid={`remediation-${id}`}>
      {(phase === 'idle' || phase === 'confirm' || phase === 'submitting' || phase === 'done' || phase === 'failed') && phase !== 'done' && (
        <button
          ref={openerRef}
          type="button"
          onClick={() => { setMessage(''); setPhase('confirm'); }}
          disabled={phase !== 'idle' && phase !== 'failed'}
          className={btnClass}
        >
          {entry.label}
        </button>
      )}
      {phase === 'queued' && (
        <span className={`text-xs ${themeClasses.text.secondary} inline-flex items-center gap-1`} role="status">
          <Loader2 className="w-3 h-3 animate-spin" />
          {message}
        </span>
      )}
      {(phase === 'done' || phase === 'failed') && message && (
        <span
          role={phase === 'failed' ? 'alert' : 'status'}
          className={`text-xs ${phase === 'failed' ? 'text-red-700 dark:text-red-300' : 'text-green-700 dark:text-green-300'}`}
        >
          {message}
        </span>
      )}
      {dialog}
    </span>
  );
};

export default RemediationButton;
