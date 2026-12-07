import React, { useEffect, useMemo, useState } from 'react';
import { ShieldOff } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { usePermission } from '../../../hooks/usePermission';
import agentService, { AgentDevice, AgentMetric } from '../../../services/agentService';
import { UPDATE_RULE_MANAGERS, UPDATE_RULE_HINT_MAX, canonicalManager } from './updateRulesUtils';

interface Props {
  agentId: string;
  agent?: AgentDevice | null;
  latestMetrics?: AgentMetric | null;
  /** Called with the rules the server saved so the page can refresh its device state. */
  onSaved?: (rules: { blockedUpdateManagers: string[]; updateBlockHint: string | null }) => void;
}

/**
 * Package update rules (staff-only). Which package managers may be used to
 * update this device is configured per device; the server enforces it.
 * All values are rendered as plain text (React-escaped).
 */
export const DeviceUpdateRulesCard: React.FC<Props> = ({ agentId, agent, latestMetrics, onSaved }) => {
  const { checkPermission } = usePermission();
  const canModify = checkPermission('modify.device_update_rules.enable');

  const savedBlocked = useMemo(() => agent?.blockedUpdateManagers ?? [], [agent?.blockedUpdateManagers]);
  const savedHint = agent?.updateBlockHint ?? '';
  const [blocked, setBlocked] = useState<string[]>(savedBlocked);
  const [hint, setHint] = useState<string>(savedHint);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  // Re-sync when the saved device state changes (load / save / refresh).
  useEffect(() => { setBlocked(savedBlocked); }, [savedBlocked]);
  useEffect(() => { setHint(savedHint); }, [savedHint]);

  // Managers the device reports having (from its package data), when known.
  const reported = useMemo(() => {
    const set = new Set<string>();
    const raw = latestMetrics?.outdated_packages_data as Array<{ package_manager?: string }> | undefined;
    if (Array.isArray(raw)) raw.forEach((p) => { if (p?.package_manager) set.add(canonicalManager(p.package_manager)); });
    if (latestMetrics?.homebrew_outdated !== undefined) set.add('brew');
    if (latestMetrics?.npm_outdated !== undefined) set.add('npm');
    if (latestMetrics?.pip_outdated !== undefined) set.add('pip');
    return set;
  }, [latestMetrics]);

  const toggle = (m: string) => {
    setBlocked((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]));
    setMessage(null);
  };

  const dirty = hint !== savedHint
    || blocked.length !== savedBlocked.length
    || blocked.some((m) => !savedBlocked.includes(m));

  const save = async () => {
    if (!canModify || saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const resp = await agentService.updateDeviceUpdateRules(agentId, {
        blocked_update_managers: blocked,
        update_block_hint: hint.trim() === '' ? null : hint,
      });
      if (resp.success && resp.data) {
        setMessage({ kind: 'ok', text: 'Update rules saved.' });
        onSaved?.(resp.data);
      } else {
        setMessage({ kind: 'error', text: resp.message || 'Failed to save update rules.' });
      }
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to save update rules.' });
    } finally {
      setSaving(false);
    }
  };

  const showContainerSuggestion = agent?.containersDetected === true && !blocked.includes('dnf') && !savedBlocked.includes('dnf');

  return (
    <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-4 sm:p-6 min-w-0`} data-testid="device-update-rules-card">
      <h3 className={`text-lg font-semibold ${themeClasses.text.primary} mb-1 flex items-center`}>
        <ShieldOff className="w-5 h-5 mr-2 flex-shrink-0" />
        Package update rules
      </h3>
      <p className={`text-xs ${themeClasses.text.muted} mb-3`}>
        Package managers checked here cannot be used to update this device from the dashboard.
        {!canModify && ' You have read-only access to these rules.'}
      </p>

      {showContainerSuggestion && (
        <p className="text-xs mb-3 p-2 rounded bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-200 break-words" role="note">
          Containers were detected on this host. A host dnf update can desync containers; consider blocking dnf here and using the host&apos;s own maintenance procedure.
        </p>
      )}

      <fieldset disabled={!canModify || saving} className="min-w-0">
        <legend className="sr-only">Blocked package managers</legend>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
          {UPDATE_RULE_MANAGERS.map((m) => (
            <label key={m} className={`flex items-center gap-2 min-h-[40px] text-sm ${themeClasses.text.secondary}`}>
              <input
                type="checkbox"
                className="w-4 h-4 flex-shrink-0"
                checked={blocked.includes(m)}
                onChange={() => toggle(m)}
                aria-label={`Block ${m} updates`}
              />
              <span className="break-all">
                {m}
                {reported.has(m) && <span className={`ml-1 text-xs ${themeClasses.text.muted}`}>(on device)</span>}
              </span>
            </label>
          ))}
        </div>

        <label className={`block mt-3 text-sm font-medium ${themeClasses.text.secondary}`} htmlFor={`update-hint-${agentId}`}>
          Hint shown when an update is blocked
        </label>
        <input
          id={`update-hint-${agentId}`}
          type="text"
          value={hint}
          maxLength={UPDATE_RULE_HINT_MAX}
          onChange={(e) => { setHint(e.target.value); setMessage(null); }}
          placeholder="e.g. Use this host's own maintenance procedure"
          className={`mt-1 w-full px-3 py-2 min-h-[40px] text-sm rounded border border-gray-300 dark:border-gray-600 ${themeClasses.bg.card} ${themeClasses.text.primary}`}
        />
        <p className={`text-xs mt-1 ${themeClasses.text.muted}`}>{hint.length}/{UPDATE_RULE_HINT_MAX}</p>
      </fieldset>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={!canModify || saving || !dirty}
          className="px-4 py-2 min-h-[40px] text-sm rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {saving ? 'Saving...' : 'Save rules'}
        </button>
        {message && (
          <span
            role={message.kind === 'error' ? 'alert' : 'status'}
            className={`text-sm break-words min-w-0 ${message.kind === 'error' ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}
          >
            {message.text}
          </span>
        )}
      </div>
    </div>
  );
};

export default DeviceUpdateRulesCard;
