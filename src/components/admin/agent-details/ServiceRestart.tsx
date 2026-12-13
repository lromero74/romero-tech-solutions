import React, { useEffect, useState } from 'react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { usePermission } from '../../../hooks/usePermission';
import agentService, { AgentCommand, AgentDevice, ServiceInfo } from '../../../services/agentService';

/** Staff-only controls for restarting a monitored service from the dashboard (never shown to clients). */
export const SERVICE_RESTART_PERMISSION = 'execute.service_restart.enable';
export const SERVICE_AUTO_RESTART_PERMISSION = 'modify.service_auto_restart.enable';
const RESTART_COMMAND = 'restart_service';
const ACTIVE = ['pending', 'delivered', 'acknowledged', 'executing'];
const POLL_MS = 3000;

const REFUSALS: Record<string, string> = {
  SERVICE_RESTART_DISABLED: 'Restarting services is switched off for this device.',
  BUSY: 'A restart is already waiting or running on this device.',
  PERMISSION_DENIED: 'You do not have permission to restart services.',
};

const AUTO_REFUSALS: Record<string, string> = {
  SERVICE_RESTART_DISABLED: 'Turn on restarting from the dashboard first.',
  PERMISSION_DENIED: 'You do not have permission to change automatic restarts.',
};

const obj = (v: unknown): Record<string, unknown> => {
  if (typeof v === 'string') {
    try { return obj(JSON.parse(v)); } catch { return {}; }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
};

type Cmd = Partial<AgentCommand> & { command_params?: unknown; stdout?: unknown };

/** Owns both per-device switch values so the card and its rows agree (one source of truth). */
export function useServiceRestartEnabled(agent?: AgentDevice | null, isClient?: boolean) {
  const [enabled, setEnabledRaw] = useState(agent?.serviceRestartEnabled === true);
  const [autoEnabled, setAutoEnabled] = useState(agent?.serviceAutoRestartEnabled === true);
  useEffect(() => { setEnabledRaw(agent?.serviceRestartEnabled === true); }, [agent?.serviceRestartEnabled]);
  useEffect(() => { setAutoEnabled(agent?.serviceAutoRestartEnabled === true); }, [agent?.serviceAutoRestartEnabled]);
  // Turning the manual switch off also turns automatic restarts off (the server does the same).
  const setEnabled = (value: boolean) => {
    setEnabledRaw(value);
    if (!value) setAutoEnabled(false);
  };
  return {
    enabled: !isClient && enabled,
    setEnabled,
    autoEnabled: !isClient && enabled && autoEnabled,
    setAutoEnabled,
    isClient: !!isClient,
  };
}

interface SwitchProps {
  agentId?: string;
  state: ReturnType<typeof useServiceRestartEnabled>;
}

export const ServiceRestartSwitch: React.FC<SwitchProps> = ({ agentId, state }) => {
  const { checkPermission } = usePermission();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (state.isClient || !agentId || !checkPermission(SERVICE_RESTART_PERMISSION)) return null;

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = !state.enabled;
      const resp = await agentService.setServiceRestartEnabled(agentId, next);
      if (!resp.success) throw new Error(resp.message || 'The change was refused.');
      state.setEnabled(resp.data?.serviceRestartEnabled ?? next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The change failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-4 min-w-0">
      <label className={`flex items-start gap-3 min-h-[40px] text-sm ${themeClasses.text.primary}`}>
        <input
          type="checkbox"
          role="switch"
          className="mt-1 w-5 h-5 flex-shrink-0"
          checked={state.enabled}
          disabled={busy}
          onChange={toggle}
        />
        <span className="min-w-0">
          Allow restarting services from the dashboard
          <span className={`block text-xs ${themeClasses.text.muted}`}>
            Off by default. When on, staff with permission can restart a stopped or failed service on this device.
          </span>
        </span>
      </label>
      {error && <p role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400 break-words">{error}</p>}
    </div>
  );
};

export const ServiceAutoRestartSwitch: React.FC<SwitchProps> = ({ agentId, state }) => {
  const { checkPermission } = usePermission();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (state.isClient || !agentId || !checkPermission(SERVICE_AUTO_RESTART_PERMISSION)) return null;

  const toggle = async () => {
    if (busy || !state.enabled) return;
    setBusy(true);
    setError(null);
    try {
      const next = !state.autoEnabled;
      const resp = await agentService.setServiceAutoRestartEnabled(agentId, next);
      if (!resp.success) throw Object.assign(new Error(resp.message || 'The change was refused.'), { code: (resp as { code?: string }).code });
      state.setAutoEnabled(resp.data?.serviceAutoRestartEnabled ?? next);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      setError(AUTO_REFUSALS[code] ?? (err instanceof Error ? err.message : 'The change failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-4 min-w-0">
      <label className={`flex items-start gap-3 min-h-[40px] text-sm ${themeClasses.text.primary}`}>
        <input
          type="checkbox"
          role="switch"
          className="mt-1 w-5 h-5 flex-shrink-0"
          checked={state.autoEnabled}
          disabled={busy || !state.enabled}
          onChange={toggle}
        />
        <span className="min-w-0">
          Automatically restart critical services
          <span className={`block text-xs ${themeClasses.text.muted}`}>
            When a critical service stays stopped for 5 minutes, RTS restarts it once. At most once an hour per service; it stops after two failed tries and raises an alert each time. Skipped during maintenance windows.
          </span>
          {!state.enabled && (
            <span className={`block text-xs ${themeClasses.text.muted}`}>Turn on restarting from the dashboard first.</span>
          )}
        </span>
      </label>
      {error && <p role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400 break-words">{error}</p>}
    </div>
  );
};

interface ButtonProps {
  agentId?: string;
  deviceName?: string;
  service: ServiceInfo;
  switchEnabled: boolean;
  commands?: AgentCommand[];
  onCommandsChanged?: () => void;
}

export const ServiceRestartButton: React.FC<ButtonProps> = ({
  agentId, deviceName, service, switchEnabled, commands = [], onCommandsChanged,
}) => {
  const { checkPermission } = usePermission();
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [trackedId, setTrackedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tracked = trackedId ? (commands as Cmd[]).find((c) => c.id === trackedId) : undefined;
  const trackedActive = !!trackedId && (!tracked || ACTIVE.includes(String(tracked.status)));
  // Any queued restart of this service (ours or a colleague's) blocks another one.
  const pending = (commands as Cmd[]).some(
    (c) => c.command_type === RESTART_COMMAND && ACTIVE.includes(String(c.status))
      && obj(c.command_params).service === service.name,
  );
  const waiting = sending || trackedActive || pending;

  useEffect(() => {
    if (!trackedActive || !onCommandsChanged) return undefined;
    const timer = setInterval(onCommandsChanged, POLL_MS);
    return () => clearInterval(timer);
  }, [trackedActive, onCommandsChanged]);

  if (!agentId || !switchEnabled || !checkPermission(SERVICE_RESTART_PERMISSION) || service.status === 'running') {
    return null;
  }

  const send = async () => {
    setConfirming(false);
    if (waiting) return;
    setSending(true);
    setError(null);
    setTrackedId(null);
    try {
      const resp = await agentService.restartService(agentId, service.name);
      if (!resp.success || !resp.data?.command_id) throw new Error(resp.message || 'The request was refused.');
      setTrackedId(resp.data.command_id);
      onCommandsChanged?.();
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      setError(REFUSALS[code] ?? (err instanceof Error ? err.message : 'The request failed.'));
    } finally {
      setSending(false);
    }
  };

  // Outcome comes only from the command's own completion record, never from the click.
  let outcome: { ok: boolean; text: string } | null = null;
  if (tracked && !ACTIVE.includes(String(tracked.status))) {
    const result = obj(tracked.stdout);
    const message = typeof result.message === 'string' ? result.message : '';
    const ok = tracked.status === 'completed' && (result.status_after === undefined || result.status_after === 'running');
    outcome = {
      ok,
      text: message || tracked.error_message || (ok ? `${service.display_name} is running.` : 'The restart did not complete.'),
    };
  }

  const btn = 'px-3 py-2 min-h-[40px] text-xs rounded disabled:opacity-50 disabled:cursor-not-allowed';
  const secondary = `${btn} border border-gray-300 dark:border-gray-600 ${themeClasses.text.primary}`;
  const name = deviceName || 'this device';

  return (
    <>
      <button type="button" className={secondary} disabled={waiting} onClick={() => { setError(null); setConfirming(true); }}>
        {waiting ? 'Restarting...' : 'Restart'}
      </button>
      {trackedActive && !sending && (
        <p role="status" className={`basis-full text-xs ${themeClasses.text.muted}`}>Waiting for the device to report back.</p>
      )}
      {error && <p role="alert" className="basis-full text-xs text-red-600 dark:text-red-400 break-words">{error}</p>}
      {outcome && (
        <p
          role={outcome.ok ? 'status' : 'alert'}
          className={`basis-full text-xs break-words ${outcome.ok ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}
        >
          {outcome.text}
        </p>
      )}
      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby={`restart-${service.name}`} className={`${themeClasses.bg.card} rounded-lg p-4 sm:p-6 w-full max-w-md max-h-full overflow-y-auto`}>
            <h4 id={`restart-${service.name}`} className={`text-base font-semibold ${themeClasses.text.primary} mb-2 break-words`}>
              Restart {service.display_name || service.name} on {name}?
            </h4>
            <p className={`text-sm ${themeClasses.text.secondary}`}>This briefly interrupts it.</p>
            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <button type="button" className={secondary} onClick={() => setConfirming(false)}>Cancel</button>
              <button type="button" className={`${btn} bg-blue-600 text-white hover:bg-blue-700`} onClick={send}>Restart service</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
