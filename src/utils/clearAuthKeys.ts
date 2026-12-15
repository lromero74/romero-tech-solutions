/**
 * Narrowly-scoped auth storage wipe for the magic-link entry points.
 *
 * A stale session breaks magic-link login, so the agent-login pages used to
 * call localStorage.clear() + sessionStorage.clear() — wiping unrelated form
 * drafts and other tabs' state on any visit with ?token= present. This helper
 * removes only known auth keys. It is an explicit allowlist, not a substring
 * match: /auth|session|token/i would also eat `authorName` or
 * `authenticationTutorialSeen` (bug-sweep H1 review).
 */
const EXACT_AUTH_KEYS = new Set([
  'authUser',
  'authTimestamp',
  'sessionToken',
  'mfaVerified',
  'sessionConfig',
  'sessionData',
  'clientData',
  'user',
]);

const ROLE_PREFIXES = ['admin', 'executive', 'employee', 'technician', 'sales', 'client'];

const VENDOR_PREFIXES = ['CognitoIdentityServiceProvider.', 'amplify'];

function isAuthKey(key: string): boolean {
  if (EXACT_AUTH_KEYS.has(key)) return true;
  for (const role of ROLE_PREFIXES) {
    if (key.startsWith(`${role}_`)) {
      const rest = key.slice(role.length + 1);
      if (EXACT_AUTH_KEYS.has(rest)) return true;
    }
  }
  return VENDOR_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function clearAuthKeys(storage: Storage): string[] {
  const removed: string[] = [];
  // Snapshot keys first: removing while iterating is not reliable.
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null) keys.push(key);
  }
  for (const key of keys) {
    if (isAuthKey(key)) {
      storage.removeItem(key);
      removed.push(key);
    }
  }
  return removed;
}
