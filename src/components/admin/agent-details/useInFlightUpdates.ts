import { useCallback, useEffect, useRef, useState } from 'react';
import agentService from '../../../services/agentService';
import { websocketService } from '../../../services/websocketService';

export interface ProgressTick {
  phase: string;
  percent: number;
  current_index: number;
  total: number;
  package: string;
  message: string;
  updated_at: string;
}

export interface InFlightUpdate {
  commandId: string;
  manager: string;
  packages: string[];
  scope: 'all' | 'selected' | 'security_only';
  status: 'queued' | 'running' | 'completed' | 'partial' | 'failed';
  progress?: ProgressTick;
  error?: string;
  result?: any;
}

function parseParams(raw: any): { manager: string; packages: string[]; scope: any } {
  let p = raw;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch { p = {}; }
  }
  if (!p || typeof p !== 'object') return { manager: '', packages: [], scope: 'all' };
  return {
    manager: typeof p.manager === 'string' ? p.manager : '',
    packages: Array.isArray(p.packages) ? p.packages.filter((x: any) => typeof x === 'string') : [],
    scope: p.scope || 'all',
  };
}

/**
 * Tracks in-flight update_packages commands for one agent without blocking
 * the dashboard. Seeds from the command list (so a refresh mid-install still
 * shows the row) and follows websocket progress/completion events live.
 */
export function useInFlightUpdates(agentId: string | undefined, onCompleted?: (info: {
  commandId: string;
  succeeded: string[];
  status: 'completed' | 'completed_with_failures' | 'failed';
}) => void) {
  const [inFlight, setInFlight] = useState<InFlightUpdate[]>([]);
  const onCompletedRef = useRef(onCompleted);
  useEffect(() => { onCompletedRef.current = onCompleted; }, [onCompleted]);

  // Seed from still-open update_packages rows so a reload mid-install
  // keeps the inline badge instead of going blank.
  useEffect(() => {
    if (!agentId) return;
    let cancelled = false;
    (async () => {
      try {
        const resp = await agentService.getAgentCommands(agentId);
        if (cancelled || !resp.success || !resp.data) return;
        const rows = resp.data.commands || [];
        const open = rows.filter((r: any) =>
          r.command_type === 'update_packages' &&
          ['pending', 'delivered', 'acknowledged', 'executing'].includes(r.status));
        if (open.length === 0) return;
        setInFlight(prev => {
          const known = new Set(prev.map(u => u.commandId));
          const seeded = open
            .filter((r: any) => !known.has(r.id))
            .map((r: any) => {
              const parsed = parseParams(r.command_params);
              const rowProgress = r?.result_payload?.progress as ProgressTick | undefined;
              return {
                commandId: r.id,
                manager: parsed.manager,
                packages: parsed.packages,
                scope: parsed.scope,
                status: r.status === 'executing' || rowProgress ? 'running' as const : 'queued' as const,
                progress: rowProgress,
              } as InFlightUpdate;
            });
          return seeded.length > 0 ? [...prev, ...seeded] : prev;
        });
      } catch {
        // Seeding is best-effort; live websocket events still work.
      }
    })();
    return () => { cancelled = true; };
  }, [agentId]);

  useEffect(() => {
    if (!agentId) return;
    const unsubProgress = websocketService.onAgentCommandProgress((evt: any) => {
      if (evt.agent_id !== agentId) return;
      if (evt.command_type && evt.command_type !== 'update_packages') return;
      setInFlight(prev => {
        if (!prev.some(u => u.commandId === evt.command_id)) return prev;
        return prev.map(u => u.commandId === evt.command_id
          ? { ...u, status: 'running' as const, progress: evt.progress || u.progress }
          : u);
      });
    });
    const unsubComplete = websocketService.onAgentCommandCompleted((evt: any) => {
      if (evt.agent_id !== agentId) return;
      if (evt.command_type && evt.command_type !== 'update_packages') return;
      const terminalStatus = evt.status === 'completed' ? 'completed'
        : evt.status === 'completed_with_failures' ? 'partial' : 'failed';
      setInFlight(prev => prev.map(u => u.commandId === evt.command_id
        ? { ...u, status: terminalStatus as InFlightUpdate['status'], result: evt.result, error: evt.error }
        : u));
      if (terminalStatus === 'completed' || terminalStatus === 'partial') {
        const results = Array.isArray(evt.result?.results) ? evt.result.results : [];
        const succeeded = results
          .filter((r: any) => r.outcome === 'succeeded'
            || (r.outcome === 'skipped' && r.skipped_reason === 'already_at_latest'))
          .map((r: any) => r.package)
          .filter((x: any) => typeof x === 'string');
        onCompletedRef.current?.({
          commandId: evt.command_id,
          succeeded,
          status: evt.status,
        });
      } else if (terminalStatus === 'failed') {
        onCompletedRef.current?.({ commandId: evt.command_id, succeeded: [], status: 'failed' });
      }
    });
    return () => { unsubProgress(); unsubComplete(); };
  }, [agentId]);

  const queue = useCallback((commandId: string, info: { manager: string; packages: string[]; scope: any }) => {
    setInFlight(prev => prev.some(u => u.commandId === commandId)
      ? prev
      : [...prev, { commandId, manager: info.manager, packages: info.packages, scope: info.scope, status: 'queued' as const }]);
  }, []);

  const dismiss = useCallback((commandId: string) => {
    setInFlight(prev => prev.filter(u => u.commandId !== commandId));
  }, []);

  return { inFlight, queue, dismiss };
}
