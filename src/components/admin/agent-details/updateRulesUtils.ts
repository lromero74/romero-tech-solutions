/**
 * Per-device package update rules: shared client-side helpers.
 * The backend (backend/utils/updateRules.js) is authoritative; this only
 * drives the UI (checkbox list, disabled buttons).
 */

// Mirrors backend ALLOWED_UPDATE_MANAGERS.
export const UPDATE_RULE_MANAGERS = [
  'apt', 'dnf', 'pacman', 'zypper', 'brew', 'pip', 'npm',
  'cargo', 'gem', 'flatpak', 'snap', 'winget', 'choco', 'winupdate',
] as const;

export const UPDATE_RULE_HINT_MAX = 200;

// Agent-reported package_manager values -> canonical update manager name.
const MANAGER_ALIAS: Record<string, string> = {
  homebrew: 'brew', brew: 'brew', pip3: 'pip', yum: 'dnf',
};

export function canonicalManager(name: string | null | undefined): string {
  const n = String(name ?? '').trim().toLowerCase();
  return MANAGER_ALIAS[n] ?? n;
}

export function isManagerBlocked(blocked: string[] | undefined | null, manager: string | null | undefined): boolean {
  return Array.isArray(blocked) && blocked.includes(canonicalManager(manager));
}

export const BLOCKED_TOOLTIP = 'Blocked by an admin rule on this device';
