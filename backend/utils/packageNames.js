// Package-name validation for update_packages commands (defense in depth).
//
// Port of the authoritative Go implementation in the RTS monitoring agent
// (rts-monitoring-agent/internal/updatepkgs/validate.go). The agent re-validates
// everything itself; this runs at enqueue time so bad requests get a clear
// HTTP 400 instead of being stored and shipped to a root/SYSTEM process.
// Keep the grammar in sync with validate.go.

export const MAX_PACKAGES_PER_REQUEST = 500;
const MAX_PACKAGE_NAME_LEN = 200;

// Fallback for managers without a dedicated rule.
const generalNameRe = /^[A-Za-z0-9][A-Za-z0-9+._:@/~=-]*$/;

const managerNameRes = new Map([
  ['apt', /^[a-z0-9][a-z0-9+.-]*(:[a-z0-9-]+)?$/],
  ['dnf', /^[A-Za-z0-9][A-Za-z0-9+._~:-]*$/],
  ['zypper', /^[A-Za-z0-9][A-Za-z0-9+._~:-]*$/],
  ['pacman', /^[A-Za-z0-9@][A-Za-z0-9@._+-]*$/],
  ['pip', /^[A-Za-z0-9][A-Za-z0-9._-]*$/],
  ['gem', /^[A-Za-z0-9][A-Za-z0-9._-]*$/],
  ['cargo', /^[A-Za-z0-9][A-Za-z0-9_-]*$/],
  ['npm', /^(@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/],
  ['brew', /^[A-Za-z0-9][A-Za-z0-9+._@-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*){0,2}$/],
  ['snap', /^[a-z0-9][a-z0-9-]*$/],
  ['flatpak', /^[A-Za-z0-9][A-Za-z0-9._-]*$/],
  ['winget', /^[A-Za-z0-9][A-Za-z0-9._+-]*$/],
  ['choco', /^[A-Za-z0-9][A-Za-z0-9._-]*$/],
  // Go: (?i:KB[0-9]{4,9}|<guid>) -> whole expression case-insensitive.
  ['winupdate', /^(?:KB[0-9]{4,9}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i]
]);

// Render a rejected value safely for responses/logs: control characters
// stripped, truncated to 60 chars, escaped so hostile bytes never echo raw.
function quoteForError(value) {
  let s = typeof value === 'string' ? value : String(typeof value);
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '');
  if (s.length > 60) s = `${s.slice(0, 60)}...`;
  return JSON.stringify(s);
}

/**
 * Validate server-supplied package names for a manager.
 * Never throws. Returns { ok: true } or { ok: false, error }.
 */
export function validatePackageNames(manager, names) {
  try {
    if (typeof manager !== 'string' || manager.length === 0) {
      return { ok: false, error: 'manager must be a non-empty string' };
    }
    if (!Array.isArray(names)) {
      return { ok: false, error: 'packages must be an array' };
    }
    if (names.length === 0) {
      return { ok: false, error: 'no package names provided' };
    }
    if (names.length > MAX_PACKAGES_PER_REQUEST) {
      return { ok: false, error: `too many packages: ${names.length} (max ${MAX_PACKAGES_PER_REQUEST})` };
    }
    const re = managerNameRes.get(manager) || generalNameRe;
    for (let i = 0; i < names.length; i++) {
      const n = names[i];
      if (
        typeof n !== 'string' ||
        n.length === 0 ||
        Buffer.byteLength(n, 'utf8') > MAX_PACKAGE_NAME_LEN ||
        !re.test(n)
      ) {
        return {
          ok: false,
          error: `invalid package name at index ${i} for manager ${quoteForError(manager)}: ${quoteForError(n)}`
        };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'package names could not be validated' };
  }
}
