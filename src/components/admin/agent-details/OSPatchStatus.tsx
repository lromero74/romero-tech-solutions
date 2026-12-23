import React, { useEffect, useMemo, useState } from 'react';
import { Shield, Download, RefreshCw, AlertTriangle, Rocket, ChevronDown, ChevronRight } from 'lucide-react';
import { themeClasses } from '../../../contexts/ThemeContext';
import { AgentDetailsComponentProps } from './types';
import { useOptionalClientLanguage } from '../../../contexts/ClientLanguageContext';
import { UpdatePackageDialog } from './UpdatePackageDialog';
import { isManagerBlocked, BLOCKED_TOOLTIP } from './updateRulesUtils';
import { ChangelogDialog } from './ChangelogDialog';
import { useInFlightUpdates } from './useInFlightUpdates';
import { InlineUpdateStatus } from './InlineUpdateStatus';
import { ErrataHover } from './ErrataHover';
import { formatDownloadSize } from './packageDisplayUtils';
import { MaintenanceWindowPointer } from './MaintenanceWindowPointer';
import { agentService } from '../../../services/agentService';
import {
  formatElapsed,
  computeRebootInfo,
  managerAlias,
  filterVisiblePatches,
  getUpdatableManagers,
} from './osPatchUtils';

interface DialogTarget {
  manager: string;
  packages: string[];
  scope: 'all' | 'selected';
}

interface ChangelogTarget {
  manager: string;
  packageName: string;
  fromVersion: string;
  toVersion: string;
}

export const OSPatchStatus: React.FC<AgentDetailsComponentProps & { agentId?: string }> = ({ latestMetrics, agentId, agent, commands }) => {
  const { t } = useOptionalClientLanguage();
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [changelog, setChangelog] = useState<ChangelogTarget | null>(null);
  const [tableOpen, setTableOpen] = useState(true);

  // Optimistic-hide: same pattern as PackageManagerStatus. When an
  // update succeeds the affected package's row vanishes immediately
  // even though the underlying patches list won't refresh until the
  // next agent metric. Reset the hide-set whenever fresh data lands.
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const patchesRaw = latestMetrics?.os_patches_data;
  useEffect(() => {
    setHidden(new Set());
  }, [patchesRaw]);

  const visiblePatches = useMemo(
    () => filterVisiblePatches(patchesRaw as any[], hidden),
    [patchesRaw, hidden]
  );
  // Inline (non-blocking) update tracking shared with PackageManagerStatus.
  const { inFlight, queue, dismiss } = useInFlightUpdates(agentId, ({ succeeded }) => {
    if (succeeded.length === 0 || !Array.isArray(patchesRaw)) return;
    setHidden(prev => {
      const next = new Set(prev);
      for (const name of succeeded) {
        for (const row of patchesRaw as any[]) {
          if (row.name === name) next.add(`${row.package_manager}|${name}`);
        }
      }
      return next;
    });
  });

  const distroUpgrade = latestMetrics?.distro_upgrade;
  // Track Reboot button state up here (before any early returns) so
  // the React hook order stays stable across render passes.
  const [rebootRequested, setRebootRequested] = useState(false);
  const [rebootMinutes, setRebootMinutes] = useState(1);

  // Distro-upgrade trigger state. Local-only; the post-trigger
  // dashboard view is the existing pending_action_commands flow
  // (the agent_commands row stays in 'executing' until the host
  // reboots and comes back on the new release).
  const [upgradeStarting, setUpgradeStarting] = useState(false);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);

  // "Rebooting since…" badge — computed before the early return so
  // the tick-effect below has a stable dependency. computeRebootInfo
  // tolerates an undefined latestMetrics.
  const rebootInfo = computeRebootInfo(commands, agent);
  const isRebooting = !!rebootInfo;

  // Unknown scan: carried last-knowns must never render as clean
  // verdicts. Numbers stay (banner explains their age); every green
  // "up to date / none pending / not required" caption does not.
  const scanUnknown = latestMetrics?.patch_scan_ok === false;
  const unknownCaption = latestMetrics?.patch_scan_at
    ? `Unknown — last successful scan ${new Date(latestMetrics.patch_scan_at).toLocaleString()}`
    : 'Unknown — no successful scan yet';

  // Tick state forces a re-render once a second WHILE a reboot is in
  // progress, so the "Rebooting since X:XX" elapsed counter stays
  // current without needing a websocket event for every second.
  // Gated on isRebooting so the rest of the page doesn't re-render
  // every second — that previously caused UpdatePackageDialog's
  // 5-second poll-fallback delay to reset before it could fire,
  // leaving the modal stuck on "Waiting for the agent to pick it up"
  // any time a websocket completion event was missed.
  const [, setNowTick] = useState(0);
  useEffect(() => {
    if (!isRebooting) return;
    const id = setInterval(() => setNowTick(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [isRebooting]);

  if (!latestMetrics || latestMetrics.patches_available === undefined) return null;

  const hasList = visiblePatches.length > 0;
  const securityCount = latestMetrics.security_patches_available || 0;
  const pendingRebootPatches = visiblePatches.filter((p: any) => p.package_manager === 'winupdate-reboot');

  const handleRebootHost = async () => {
    if (!agentId) return;
    const minutes = Math.max(1, Math.min(60, rebootMinutes || 1));
    if (!confirm(`Reboot this device in ${minutes} minute${minutes === 1 ? '' : 's'}?\n\nAny installed-but-pending Windows updates will take effect after the restart.`)) return;
    setRebootRequested(true);
    try {
      await agentService.requestRebootHost(agentId, { delay_seconds: minutes * 60 });
    } catch {
      // The dashboard will surface failures via the standard
      // command-history flow; nothing meaningful to do here.
    } finally {
      setTimeout(() => setRebootRequested(false), 5000);
    }
  };

  // Distinct managers that have an actionable "Update all <mgr>" button.
  const updatableManagers = getUpdatableManagers(visiblePatches as any[]);

  // "Refresh now" — fires a refresh_patches command at the agent.
  // The agent's response invalidates its patch cache and submits a
  // fresh metric within ~1s, replacing the stale cached list. Used
  // mainly for post-reboot verification (the cache would otherwise
  // hold the pre-reboot list for up to an hour).
  const [refreshing, setRefreshing] = useState(false);
  const handleRefreshPatches = async () => {
    if (!agentId || refreshing) return;
    setRefreshing(true);
    try {
      await agentService.requestRefreshPatches(agentId);
    } catch {
      // Refresh failures aren't actionable — the next regular
      // metric tick will eventually catch up.
    } finally {
      // Clear the spinner after a short window. The fresh metric
      // typically lands within 1-2s; longer than that and the
      // refresh probably hit a transient error worth retrying.
      setTimeout(() => setRefreshing(false), 5000);
    }
  };

  const requestUpdate = (manager: string, pkg: string | null) => {
    const mapped = managerAlias[manager];
    if (!mapped || !agentId) return;
    setDialog({
      manager: mapped,
      packages: pkg ? [pkg] : [],
      scope: pkg ? 'selected' : 'all',
    });
  };

  return (
    <div className={`${themeClasses.bg.card} ${themeClasses.shadow.md} rounded-lg p-6`}>
      <div className="flex items-center justify-between mb-4">
        <h3 className={`text-lg font-semibold ${themeClasses.text.primary} flex items-center`}>
          <Shield className="w-5 h-5 mr-2" />
          {t('agentDetails.osPatchStatus.title', undefined, 'OS Patch Status')}
        </h3>
        {agentId && (
          <button
            onClick={handleRefreshPatches}
            disabled={refreshing}
            title="Force the agent to re-scan for OS patches now (otherwise refreshes hourly)"
            className={`flex items-center gap-1 px-2 py-1 text-xs rounded ${themeClasses.bg.hover} ${themeClasses.text.secondary} disabled:opacity-50 disabled:cursor-not-allowed`}>
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
      </div>
      {agentId && <InlineUpdateStatus updates={inFlight} onDismiss={dismiss} />}

      {/* Distro release upgrade banner — surfaced first because it's
          the highest-impact action available on this panel. */}
      {distroUpgrade && (
        <div className="mb-4 p-3 bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg">
          <div className="flex items-start gap-3">
            <Rocket className="w-5 h-5 text-purple-600 dark:text-purple-400 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-purple-900 dark:text-purple-200 mb-1">
                Major OS upgrade available: {distroUpgrade.current_release} → {distroUpgrade.available_release}
              </p>
              <p className="text-xs text-purple-800 dark:text-purple-300 mb-2">
                A new {distroUpgrade.distro || 'Linux'} release is available. This is a multi-thousand-package upgrade
                and typically requires a reboot. Per-package updates below will not bring the system to the new
                release on their own.
              </p>
              {distroUpgrade.upgrade_command && (
                <div className="flex items-center gap-2 flex-wrap">
                  <code className="px-2 py-1 text-xs rounded bg-purple-100 dark:bg-purple-900/40 text-purple-900 dark:text-purple-200 break-all">
                    {distroUpgrade.upgrade_command}
                  </code>
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(distroUpgrade.upgrade_command!).catch(() => {});
                    }}
                    className="px-2 py-1 text-xs font-medium rounded bg-purple-600 text-white hover:bg-purple-700 flex-shrink-0">
                    Copy
                  </button>
                  {/* Linux-only auto-trigger button. macOS distros land
                      here too (CheckDistroUpgrade returns the
                      `softwareupdate --install -a` command for darwin),
                      but the agent's runDistroUpgrade is Linux-only —
                      the macOS path remains "open System Settings".
                      Hide the trigger when distro is darwin to avoid
                      surfacing a button that will fail. */}
                  {distroUpgrade.distro && distroUpgrade.distro !== 'macos' && agentId && (
                    <button
                      disabled={upgradeStarting}
                      onClick={async () => {
                        if (!confirm(
                          `Start upgrade of ${distroUpgrade.distro || 'this'} from ` +
                          `${distroUpgrade.current_release} → ${distroUpgrade.available_release}?\n\n` +
                          `What happens next:\n` +
                          `• A confirmation dialog pops on the user's desktop\n` +
                          `• User clicks "Start Upgrade" or "Cancel" (5 min timeout)\n` +
                          `• If approved: thousands of packages get replaced (~30+ min)\n` +
                          `• The host reboots mid-process\n` +
                          `• Dashboard tracks completion when the new release heartbeats back\n\n` +
                          `If no graphical user is logged in, the command will fail. ` +
                          `Continue?`
                        )) return;
                        setUpgradeStarting(true);
                        setUpgradeError(null);
                        try {
                          await agentService.requestUpgradeDistro(agentId, {
                            upgrade_command: distroUpgrade.upgrade_command!,
                            current_release: distroUpgrade.current_release,
                            available_release: distroUpgrade.available_release,
                            distro: distroUpgrade.distro,
                          });
                        } catch (e: any) {
                          setUpgradeError(e?.message || 'Failed to send upgrade command');
                        } finally {
                          setUpgradeStarting(false);
                        }
                      }}
                      className="px-3 py-1 text-xs font-semibold rounded bg-purple-700 text-white hover:bg-purple-800 disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0"
                      title="Sends the upgrade command to the agent. The user on the device gets a confirmation dialog before anything runs.">
                      {upgradeStarting ? 'Sending…' : 'Start Upgrade'}
                    </button>
                  )}
                </div>
              )}
              {upgradeError && (
                <p className="text-xs text-red-600 dark:text-red-400 mt-2">
                  Failed to start upgrade: {upgradeError}
                </p>
              )}
              <p className="text-xs text-purple-700 dark:text-purple-400 mt-2 italic">
                User on the device must approve before the upgrade runs. The host reboots mid-process —
                expect 30+ minutes of downtime. Click Copy to run the command manually instead.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Reboot-in-progress banner: agent picked up a reboot_host
          command and we're inside the post-command window where it
          should be coming back up. Distinct from "Offline" so the
          user can see this is an expected outage they triggered. */}
      {rebootInfo && (
        <div className="mb-4 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
          <div className="flex items-center gap-3">
            <RefreshCw className="w-5 h-5 text-blue-600 dark:text-blue-400 flex-shrink-0 animate-spin" style={{ animationDuration: '3s' }} />
            <div className="flex-1">
              <p className="text-sm font-semibold text-blue-900 dark:text-blue-200">
                Rebooting since {formatElapsed(rebootInfo.elapsedMs)}…
              </p>
              <p className="text-xs text-blue-800 dark:text-blue-300">
                The agent will reconnect automatically once the host comes back up.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Reboot-required banner: shown when there are installed
          updates waiting for a system restart, OR when the agent
          set patches_require_reboot=true (meaning a pending update
          will require a reboot once installed). Hidden while a
          reboot is already in progress (rebootInfo above takes
          over). The form lets the user pick a delay in minutes
          (default 1) before clicking; the agent's shutdown
          command fires after that delay so the user has time to
          save work / close apps. */}
      {agentId && !rebootInfo && (pendingRebootPatches.length > 0 || latestMetrics.patches_require_reboot) && (
        <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
          <div className="flex items-start gap-3">
            <RefreshCw className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200 mb-1">
                {pendingRebootPatches.length > 0
                  ? `${pendingRebootPatches.length} update${pendingRebootPatches.length === 1 ? '' : 's'} installed and waiting for restart`
                  : 'A reboot is required to complete pending updates'}
              </p>
              <p className="text-xs text-amber-800 dark:text-amber-300 mb-2">
                Restarting will close any open applications on the device. The agent reconnects automatically once the host comes back up.
              </p>
              <div className="flex items-center gap-2">
                <label className="text-xs text-amber-900 dark:text-amber-200">
                  Restart in
                </label>
                <input
                  type="number"
                  min="1"
                  max="60"
                  value={rebootMinutes}
                  onChange={(e) => setRebootMinutes(Math.max(1, Math.min(60, parseInt(e.target.value, 10) || 1)))}
                  className="w-16 px-2 py-1 text-xs rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                  disabled={rebootRequested}
                />
                <span className="text-xs text-amber-900 dark:text-amber-200">
                  minute{rebootMinutes === 1 ? '' : 's'}
                </span>
                <button
                  onClick={handleRebootHost}
                  disabled={rebootRequested}
                  className="px-3 py-1.5 text-xs font-medium rounded bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed">
                  {rebootRequested ? 'Reboot scheduled…' : 'Restart device now'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Stuck-service banner: the scanner has timed out repeatedly, so
          the OS update service itself is wedged — on macOS only a reboot
          clears it (SIP blocks every in-place recovery). Shown instead of
          the generic unknown banner so the fix is actionable. */}
      {latestMetrics.update_service_stuck === true ? (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-red-700 dark:text-red-300 mb-1">
                Update service stuck — reboot this device
              </p>
              <p className="text-xs text-red-600 dark:text-red-400">
                Patch scans keep timing out because the update service on this device has stopped
                responding. The agent cannot restart it — rebooting is the only fix. Counts below are
                the last-known values.
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {/* Unknown-scan banner: the agent hasn't completed a patch scan
          recently (cold cache after a restart, or a failing scan), so the
          counts below are carried last-knowns — shown for context, but
          explicitly not a clean bill of health. */}
      {latestMetrics.update_service_stuck !== true && latestMetrics.patch_scan_ok === false && (
        <div className="mb-4 p-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-lg">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-gray-500 dark:text-gray-400 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">
                Patch status unknown
                {latestMetrics.patch_scan_at
                  ? ` — last successful scan ${new Date(latestMetrics.patch_scan_at).toLocaleString()}`
                  : ''}
              </p>
              <p className="text-xs text-gray-600 dark:text-gray-400">
                The agent hasn&apos;t completed a patch scan recently. Counts below are the last-known values;
                this device may still need updates or a restart. They refresh automatically once the agent&apos;s next scan succeeds.
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
        <div>
          <div className="flex items-baseline gap-2 mb-2">
            <div className="flex items-center gap-2">
              <Download className={`w-4 h-4 ${themeClasses.text.muted}`} />
              <span className={`text-sm font-medium ${themeClasses.text.secondary}`}>{t('agentDetails.osPatchStatus.updatesAvailable', undefined, 'Updates Available:')}</span>
            </div>
            <span className={`text-lg font-bold ${
              scanUnknown ? 'text-gray-500 dark:text-gray-400' :
              latestMetrics.patches_available === 0 ? 'text-green-600 dark:text-green-400' :
              securityCount > 0 ? 'text-red-600 dark:text-red-400' :
              'text-yellow-600 dark:text-yellow-400'
            }`}>
              {visiblePatches.length || latestMetrics.patches_available}
            </span>
          </div>
          {scanUnknown ? (
            <p className="text-xs text-gray-500 dark:text-gray-400">{unknownCaption}</p>
          ) : latestMetrics.patches_available === 0 ? (
            <p className={`text-xs ${themeClasses.text.muted}`}>{t('agentDetails.osPatchStatus.systemUpToDate', undefined, 'System is up to date')}</p>
          ) : (
            <p className={`text-xs ${themeClasses.text.muted}`}>
              {visiblePatches.length || latestMetrics.patches_available} {(visiblePatches.length || latestMetrics.patches_available) !== 1 ? 'updates available' : 'update available'}
            </p>
          )}
        </div>

        <div>
          <div className="flex items-baseline gap-2 mb-2">
            <div className="flex items-center gap-2">
              <Shield className={`w-4 h-4 ${themeClasses.text.muted}`} />
              <span className={`text-sm font-medium ${themeClasses.text.secondary}`}>{t('agentDetails.osPatchStatus.securityUpdates', undefined, 'Security Updates:')}</span>
            </div>
            <span className={`text-lg font-bold ${
              scanUnknown ? 'text-gray-500 dark:text-gray-400' :
              securityCount === 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'
            }`}>
              {securityCount}
            </span>
          </div>
          {scanUnknown ? (
            <p className="text-xs text-gray-500 dark:text-gray-400">{unknownCaption}</p>
          ) : securityCount === 0 ? (
            <p className={`text-xs ${themeClasses.text.muted}`}>{t('agentDetails.osPatchStatus.noSecurityUpdates', undefined, 'No security updates pending')}</p>
          ) : (
            <p className="text-xs text-red-600 dark:text-red-400">
              {securityCount} {securityCount !== 1 ? 'security updates required' : 'security update required'}
            </p>
          )}
        </div>

        <div>
          <div className="flex items-baseline gap-2 mb-2">
            <div className="flex items-center gap-2">
              <RefreshCw className={`w-4 h-4 ${themeClasses.text.muted}`} />
              <span className={`text-sm font-medium ${themeClasses.text.secondary}`}>{t('agentDetails.osPatchStatus.rebootStatus', undefined, 'Reboot Status:')}</span>
            </div>
            <span className={`text-lg font-bold ${
              scanUnknown ? 'text-gray-500 dark:text-gray-400' :
              latestMetrics.patches_require_reboot ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'
            }`}>
              {scanUnknown ? 'Unknown' : latestMetrics.patches_require_reboot ? 'Required' : 'Not Required'}
            </span>
          </div>
          {scanUnknown ? (
            <p className="text-xs text-gray-500 dark:text-gray-400">{unknownCaption}</p>
          ) : latestMetrics.patches_require_reboot ? (
            <p className="text-xs text-red-600 dark:text-red-400">{t('agentDetails.osPatchStatus.restartNeeded', undefined, 'System restart needed for updates')}</p>
          ) : (
            <p className={`text-xs ${themeClasses.text.muted}`}>{t('agentDetails.osPatchStatus.noRestartNeeded', undefined, 'No restart needed')}</p>
          )}
        </div>
      </div>

      {/* Combined warning: security + reboot, when no detailed list. */}
      {!hasList && (securityCount > 0 || latestMetrics.patches_require_reboot) && (
        <div className="mt-4 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
          <div className="flex items-start">
            <AlertTriangle className="w-5 h-5 text-yellow-600 dark:text-yellow-400 mr-2 flex-shrink-0 mt-0.5" />
            <p className="text-sm font-medium text-yellow-800 dark:text-yellow-200 min-w-0 break-words">
              {securityCount > 0 && latestMetrics.patches_require_reboot
                ? 'Security updates available and system reboot required'
                : securityCount > 0
                ? 'Security updates available — please install as soon as possible'
                : 'System reboot required to complete updates'}
            </p>
          </div>
        </div>
      )}

      {/* Per-update browsable table — clickable Latest opens
          ChangelogDialog (CVE viewer). Update buttons fire the
          existing update_packages command flow when the package's
          manager (apt/dnf/pacman) is supported. softwareupdate
          entries on macOS are read-only; the user is directed to
          Software Update via the CLT banner elsewhere. */}
      {hasList && (
        <div className="mt-4 border border-blue-200 dark:border-blue-700 rounded-lg overflow-hidden min-w-0">
          <button
            onClick={() => setTableOpen(o => !o)}
            className={`w-full flex flex-wrap items-center justify-between gap-x-3 gap-y-1 p-3 min-h-[40px] ${themeClasses.bg.hover} text-left`}>
            <div className="flex flex-wrap items-center min-w-0">
              {tableOpen
                ? <ChevronDown className={`w-4 h-4 mr-2 ${themeClasses.text.secondary}`} />
                : <ChevronRight className={`w-4 h-4 mr-2 ${themeClasses.text.secondary}`} />}
              <span className={`text-sm font-medium ${themeClasses.text.primary}`}>
                {visiblePatches.length} pending update{visiblePatches.length !== 1 ? 's' : ''}
              </span>
              {securityCount > 0 && (
                <span className="ml-2 text-xs px-2 py-0.5 rounded bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300">
                  {securityCount} security
                </span>
              )}
            </div>
            <span className={`text-xs ${themeClasses.text.muted}`}>
              click any version to view changelog/CVEs
            </span>
          </button>
          {tableOpen && (
            <div className="p-3 bg-blue-50 dark:bg-blue-900/20 max-h-96 overflow-auto">
              <MaintenanceWindowPointer agent={agent} managers={updatableManagers.map((m) => managerAlias[m])} />
              {agentId && updatableManagers.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-2">
                  {updatableManagers.map(mgr => (
                    isManagerBlocked(agent?.blockedUpdateManagers, managerAlias[mgr as string]) ? (
                      <button
                        key={mgr}
                        disabled
                        title={BLOCKED_TOOLTIP}
                        className="px-3 py-2 min-h-[40px] text-xs rounded bg-gray-300 dark:bg-gray-700 text-gray-600 dark:text-gray-300 cursor-not-allowed">
                        Update all {mgr} (blocked)
                      </button>
                    ) : (
                    <button
                      key={mgr}
                      onClick={() => requestUpdate(mgr as string, null)}
                      className="px-3 py-2 min-h-[40px] text-xs rounded bg-blue-600 text-white hover:bg-blue-700">
                      Update all {mgr}
                    </button>
                    )
                  ))}
                </div>
              )}
              <table className="w-full min-w-[32rem] text-xs">
                <thead>
                  <tr className="border-b border-blue-200 dark:border-blue-700">
                    <th className="text-left py-1 px-2 font-semibold text-blue-900 dark:text-blue-100">Package</th>
                    <th className="text-left py-1 px-2 font-semibold text-blue-900 dark:text-blue-100">Installed</th>
                    <th className="text-left py-1 px-2 font-semibold text-blue-900 dark:text-blue-100">Available</th>
                    <th className="text-left py-1 px-2 font-semibold text-blue-900 dark:text-blue-100">Source</th>
                    <th className="text-left py-1 px-2 font-semibold text-blue-900 dark:text-blue-100">Manager</th>
                    <th className="text-left py-1 px-2 font-semibold text-blue-900 dark:text-blue-100">Size</th>
                    {agentId && <th className="text-left py-1 px-2 font-semibold text-blue-900 dark:text-blue-100">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {visiblePatches.slice(0, 200).map((p: any, idx: number) => {
                    const isPendingReboot = p.package_manager === 'winupdate-reboot';
                    const canUpdate = !!agentId && !!p.package_manager && !!managerAlias[p.package_manager];
                    // Defender / Windows Update titles often embed
                    // a version in parentheses like "(Version
                    // 1.405.1234.0)". Extract it so the package
                    // column doesn't look like the same row coming
                    // back day after day — Microsoft re-releases
                    // KB2267602 (Defender definitions) several
                    // times per day, with the KB number unchanged
                    // but the version stepping up each release.
                    const versionMatch = (p.available_version || '').match(/Version\s+([\d.]+)/i);
                    const versionTag = versionMatch ? versionMatch[1] : '';
                    return (
                      <tr key={idx} className={`border-b border-blue-100 dark:border-blue-800/50 ${isPendingReboot ? 'bg-amber-50 dark:bg-amber-900/10' : ''}`}>
                        <td className="py-1 px-2 text-blue-800 dark:text-blue-200">
                          <span className="flex items-center gap-1">
                            {p.security && <Shield className="w-3 h-3 text-red-500" />}
                            <span>{p.name}</span>
                            <ErrataHover
                              manager={p.package_manager || 'os'}
                              packageName={p.name}
                              fromVersion={p.current_version || ''}
                              toVersion={p.available_version || ''}
                            />
                            {versionTag && (
                              <span className={`text-xs ${themeClasses.text.muted}`}>
                                v{versionTag}
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="py-1 px-2 text-red-600 dark:text-red-400">{p.current_version || '—'}</td>
                        <td className="py-1 px-2">
                          {p.available_version ? (
                            <button
                              onClick={() => setChangelog({
                                manager: p.package_manager || 'os',
                                packageName: p.name,
                                fromVersion: p.current_version || '',
                                toVersion: p.available_version,
                              })}
                              className="text-green-600 dark:text-green-400 hover:underline">
                              {p.available_version}
                            </button>
                          ) : (
                            <span className={themeClasses.text.muted}>—</span>
                          )}
                        </td>
                        <td className={`py-1 px-2 ${isPendingReboot ? 'text-amber-700 dark:text-amber-300 font-medium' : themeClasses.text.muted}`}>
                          {p.source || '—'}
                        </td>
                        <td className={`py-1 px-2 ${themeClasses.text.secondary}`}>{p.package_manager || '—'}</td>
                        <td className={`py-1 px-2 ${themeClasses.text.secondary}`}>{formatDownloadSize(p) ?? '—'}</td>
                        {agentId && (
                          <td className="py-1 px-2">
                            {isPendingReboot ? (
                              <span className="inline-flex items-center px-2 py-0.5 text-xs rounded bg-amber-100 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200">
                                Restart to complete
                              </span>
                            ) : canUpdate && isManagerBlocked(agent?.blockedUpdateManagers, managerAlias[p.package_manager]) ? (
                              <span className={`text-xs ${themeClasses.text.muted}`} title={BLOCKED_TOOLTIP}>Blocked</span>
                            ) : canUpdate ? (
                              <button
                                onClick={() => requestUpdate(p.package_manager, p.name)}
                                className="px-3 py-2 min-h-[40px] text-xs rounded bg-blue-600 text-white hover:bg-blue-700">
                                Update
                              </button>
                            ) : (
                              <span className={`text-xs ${themeClasses.text.muted}`}>n/a</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {visiblePatches.length > 200 && (
                <p className="text-xs text-blue-600 dark:text-blue-300 mt-2">
                  …and {visiblePatches.length - 200} more
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {dialog && agentId && dialog.manager !== 'shell' && (
        <UpdatePackageDialog
          agentId={agentId}
          manager={dialog.manager}
          packages={dialog.packages}
          scope={dialog.scope}
          onClose={() => setDialog(null)}
          onQueued={(commandId, info) => queue(commandId, info)}
          onResult={(succeeded) => {
            if (succeeded.length === 0 || !Array.isArray(patchesRaw)) return;
            setHidden(prev => {
              const next = new Set(prev);
              for (const name of succeeded) {
                for (const row of patchesRaw as any[]) {
                  if (row.name === name) {
                    next.add(`${row.package_manager}|${name}`);
                  }
                }
              }
              return next;
            });
          }}
        />
      )}
      {changelog && (
        <ChangelogDialog
          packageName={changelog.packageName}
          manager={changelog.manager}
          fromVersion={changelog.fromVersion}
          toVersion={changelog.toVersion}
          onClose={() => setChangelog(null)}
        />
      )}
    </div>
  );
};

