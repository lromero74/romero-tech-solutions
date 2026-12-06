/**
 * Staff on/off switches for the automatic backup-issue and certificate-expiry alerts.
 * system_settings key 'backup_cert_alerts' = {"backupEnabled": bool, "certificateEnabled": bool}.
 * Fail-OPEN: a missing/invalid row or a read error means both switches are ON (the pre-switch
 * behaviour). Reads are cached briefly so the metric hot path does not query per report.
 * Takes an injected queryFn(text, params). Writes invalidate the cache.
 */

export const SETTING_KEY = 'backup_cert_alerts';
export const SETTING_KEYS = ['backupEnabled', 'certificateEnabled'];
export const DEFAULT_SETTINGS = Object.freeze({ backupEnabled: true, certificateEnabled: true });
export const CACHE_TTL_MS = 30000;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const parseJson = (raw) => {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return null; }
};

let cache = null; // { value, expires }
export function resetSettingsCache() { cache = null; }

export function validateSettingsInput(input) {
  if (!isPlainObject(input)) return { ok: false, errors: ['value must be an object'] };
  const errors = [];
  for (const k of Object.keys(input)) if (!SETTING_KEYS.includes(k)) errors.push(`unexpected key: ${k}`);
  for (const k of SETTING_KEYS) {
    if (!(k in input)) errors.push(`missing key: ${k}`);
    else if (typeof input[k] !== 'boolean') errors.push(`${k} must be a boolean`);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, settings: Object.fromEntries(SETTING_KEYS.map((k) => [k, input[k]])) };
}

/** Uncached read; throws on query errors. Invalid stored value => defaults. */
export async function readSettings(queryFn) {
  const res = await queryFn('SELECT setting_value FROM system_settings WHERE setting_key = $1', [SETTING_KEY]);
  if (!res.rows || !res.rows[0]) return { ...DEFAULT_SETTINGS };
  const v = validateSettingsInput(parseJson(res.rows[0].setting_value));
  return v.ok ? v.settings : { ...DEFAULT_SETTINGS };
}

/** Cached read for the alert hot path. Never throws: errors fail open to defaults (not cached). */
export async function getSettings(queryFn, now = Date.now()) {
  if (cache && cache.expires > now) return { ...cache.value };
  try {
    const value = await readSettings(queryFn);
    cache = { value, expires: now + CACHE_TTL_MS };
    return { ...value };
  } catch (err) {
    console.warn(`alertRuleSettings: read failed, defaulting both switches ON: ${err.message}`);
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(queryFn, input) {
  const v = validateSettingsInput(input);
  if (!v.ok) return v;
  const res = await queryFn(
    `INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
     VALUES ($1, $2::jsonb, 'alerts', 'Automatic alert switches (backup issues, certificate expiry).')
     ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
     RETURNING setting_value`,
    [SETTING_KEY, JSON.stringify(v.settings)]
  );
  resetSettingsCache();
  return { ok: true, value: parseJson(res.rows[0]?.setting_value) ?? v.settings };
}
