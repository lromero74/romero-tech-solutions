/**
 * Remediation registry (pure, no React / I/O).
 *
 * Maps a displayed finding on the Agent Details page to AT MOST ONE existing,
 * safe agent action (the `security_action` command handled by the agent's
 * internal/commands/security_action.go, queued through
 * POST /api/agents/:id/security-action). Nothing here invents a new backend
 * path; if a finding has no entry there is no remote fix to offer.
 *
 * The OS / distro / agent-version rules mirror what the agent really supports
 * (see buildMacSpec / buildLinuxSpec / buildWindowsSpec in the agent repo).
 */

export type RemediationId =
  | 'firewall.enable'
  | 'firewall.disable'
  | 'clamav.install'
  | 'clamav.uninstall'
  | 'native_av.enable'
  | 'native_av.disable';

export type RemediationCapability = 'clamav' | 'native_av' | 'firewall';
export type RemediationAction = 'install' | 'uninstall' | 'enable' | 'disable';
export type RemediationRisk = 'low' | 'medium' | 'high';
export type OsKey = 'darwin' | 'linux' | 'windows';
export type LinuxFamily = 'debian' | 'rhel' | 'unknown';

export interface RemediationDevice {
  device_name?: string | null;
  os_type?: string | null;
  os_version?: string | null;
  agent_version?: string | null;
  status?: string | null;
  last_heartbeat?: string | null;
}

export interface RemediationEntry {
  id: RemediationId;
  capability: RemediationCapability;
  action: RemediationAction;
  label: string;
  risk: RemediationRisk;
  permission: string;
  os: OsKey[];
  /** Builds the plain-language "what will happen" text for a device. */
  describe: (deviceName: string, os: OsKey | null) => string;
  /** Extra risk note shown in the confirmation dialog. */
  riskNote: (os: OsKey | null) => string;
}

export const REMEDIATION_PERMISSION = 'manage.security_actions.enable';

/** Minimum agent version for firewall enable on Debian-family (and unknown) Linux:
 *  earlier agents run `ufw --force enable` without an SSH allow rule (lockout risk). */
export const FIREWALL_ENABLE_LINUX_DEBIAN_MIN_AGENT = '1.35.2';

/** An agent is considered reachable if its last heartbeat is newer than this. */
export const AGENT_FRESH_MS = 15 * 60 * 1000;

const FIREWALL_OUTBOUND_NOTE =
  "The device's agent and remote control only make outbound connections, so they should keep working, but test on one device first.";

export const REMEDIATION_REGISTRY: Readonly<Record<RemediationId, RemediationEntry>> = {
  'firewall.enable': {
    id: 'firewall.enable',
    capability: 'firewall',
    action: 'enable',
    label: 'Enable Firewall',
    risk: 'medium',
    permission: REMEDIATION_PERMISSION,
    os: ['darwin', 'linux', 'windows'],
    describe: (d, os) =>
      `This will turn the operating system firewall on for ${d}` +
      (os === 'darwin' ? ' (macOS application firewall).' : os === 'windows' ? ' (all Windows Firewall profiles).' : '.'),
    riskNote: (os) =>
      FIREWALL_OUTBOUND_NOTE + (os === 'linux' ? ' On Linux, SSH access is preserved.' : ''),
  },
  'firewall.disable': {
    id: 'firewall.disable',
    capability: 'firewall',
    action: 'disable',
    label: 'Disable Firewall',
    risk: 'high',
    permission: REMEDIATION_PERMISSION,
    os: ['darwin', 'linux', 'windows'],
    describe: (d) => `This will turn the operating system firewall OFF on ${d}.`,
    riskNote: () => 'The device will be less protected from network attacks until the firewall is turned back on.',
  },
  'clamav.install': {
    id: 'clamav.install',
    capability: 'clamav',
    action: 'install',
    label: 'Install ClamAV',
    risk: 'medium',
    permission: REMEDIATION_PERMISSION,
    os: ['darwin', 'linux', 'windows'],
    describe: (d) => `This will install the ClamAV antivirus software on ${d} using its package manager.`,
    riskNote: () => 'The install downloads software and may use noticeable CPU and disk for a few minutes.',
  },
  'clamav.uninstall': {
    id: 'clamav.uninstall',
    capability: 'clamav',
    action: 'uninstall',
    label: 'Uninstall ClamAV',
    risk: 'high',
    permission: REMEDIATION_PERMISSION,
    os: ['darwin', 'linux', 'windows'],
    describe: (d) => `This will remove the ClamAV antivirus software from ${d}.`,
    riskNote: () => 'If ClamAV is the only antivirus on this device it will be left unprotected.',
  },
  'native_av.enable': {
    id: 'native_av.enable',
    capability: 'native_av',
    action: 'enable',
    label: 'Enable Windows Defender',
    risk: 'low',
    permission: REMEDIATION_PERMISSION,
    os: ['windows'],
    describe: (d) => `This will turn Windows Defender real-time protection on for ${d}.`,
    riskNote: () => 'Real-time scanning may slightly increase CPU and disk use.',
  },
  'native_av.disable': {
    id: 'native_av.disable',
    capability: 'native_av',
    action: 'disable',
    label: 'Disable Windows Defender',
    risk: 'high',
    permission: REMEDIATION_PERMISSION,
    os: ['windows'],
    describe: (d) => `This will turn Windows Defender real-time protection OFF on ${d}.`,
    riskNote: () => 'The device will have no real-time malware protection unless another antivirus is active.',
  },
};

export function getRemediation(id: RemediationId): RemediationEntry {
  return REMEDIATION_REGISTRY[id];
}

/** Agent os_type is Go's GOOS ('darwin'|'linux'|'windows'); tolerate common aliases. */
export function normalizeOs(osType: string | null | undefined): OsKey | null {
  const v = (osType ?? '').trim().toLowerCase();
  if (v === 'darwin' || v === 'macos' || v === 'mac' || v === 'osx') return 'darwin';
  if (v === 'linux') return 'linux';
  if (v === 'windows' || v === 'win') return 'windows';
  return null;
}

/**
 * Best-effort Linux family from the free-text os_version. Mirrors the agent's
 * detectLinuxDistroFamily: rhel = rhel/fedora/centos (and ID_LIKE rhel/fedora
 * derivatives such as Rocky/Alma). Anything else (Debian, Ubuntu, unknown) is
 * NOT 'rhel', so it is treated conservatively by callers.
 */
export function detectLinuxFamily(osVersion: string | null | undefined): LinuxFamily {
  const v = (osVersion ?? '').toLowerCase();
  if (/\b(debian|ubuntu|mint|pop!?_?os|raspbian|kali)\b/.test(v)) return 'debian';
  if (/\b(rhel|red ?hat|fedora|centos|rocky|alma|oracle)\b/.test(v)) return 'rhel';
  return 'unknown';
}

/** Parse "v1.35.2", "1.35.2-beta1" -> [1,35,2]; null if not parseable. */
export function parseSemver(v: string | null | undefined): [number, number, number] | null {
  const m = /^\s*v?(\d+)\.(\d+)\.(\d+)/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** -1/0/1, or null if either side is unparseable. */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): -1 | 0 | 1 | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

/** Minimum agent version required for this action on this device, or null. */
export function minAgentVersionFor(id: RemediationId, device: RemediationDevice): string | null {
  if (id === 'firewall.enable' && normalizeOs(device.os_type) === 'linux') {
    // Only a positively identified RHEL-family host is exempt; Debian-family
    // and unknown distros may resolve to `ufw --force enable`.
    return detectLinuxFamily(device.os_version) === 'rhel' ? null : FIREWALL_ENABLE_LINUX_DEBIAN_MIN_AGENT;
  }
  return null;
}

export type SupportResult = 'ok' | 'os_unsupported' | 'agent_too_old';

export function resolveSupport(id: RemediationId, device: RemediationDevice | null | undefined): SupportResult {
  if (!device) return 'os_unsupported';
  const entry = REMEDIATION_REGISTRY[id];
  const os = normalizeOs(device.os_type);
  if (!os || !entry.os.includes(os)) return 'os_unsupported';
  const min = minAgentVersionFor(id, device);
  if (min) {
    const cmp = compareSemver(device.agent_version, min);
    if (cmp === null || cmp < 0) return 'agent_too_old';
  }
  return 'ok';
}

/** True when the agent is not marked offline and its last heartbeat is fresh. */
export function isAgentReachable(device: RemediationDevice | null | undefined, now: number = Date.now()): boolean {
  if (!device || !device.last_heartbeat) return false;
  if (device.status === 'offline') return false;
  const t = new Date(device.last_heartbeat).getTime();
  if (Number.isNaN(t)) return false;
  return now - t <= AGENT_FRESH_MS;
}

const OPEN_STATUSES = new Set(['pending', 'delivered', 'acknowledged', 'executing']);

interface CommandLike {
  command_type?: string;
  status?: string;
  command_params?: unknown;
  command_payload?: unknown;
}

/** True if an identical security_action command is still pending/in flight. */
export function hasPendingCommand(
  id: RemediationId,
  commands: ReadonlyArray<CommandLike> | undefined | null
): boolean {
  if (!commands) return false;
  const e = REMEDIATION_REGISTRY[id];
  return commands.some((c) => {
    if (c.command_type !== 'security_action' || !OPEN_STATUSES.has(c.status ?? '')) return false;
    let p: unknown = c.command_params ?? c.command_payload;
    if (typeof p === 'string') {
      try { p = JSON.parse(p); } catch { return false; }
    }
    const o = p as { capability?: unknown; action?: unknown } | null;
    return !!o && o.capability === e.capability && o.action === e.action;
  });
}
