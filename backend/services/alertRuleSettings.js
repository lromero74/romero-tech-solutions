/**
 * Staff on/off switches for the automatic backup-issue, certificate-expiry and device-offline alerts.
 * system_settings key 'backup_cert_alerts' = {"backupEnabled": bool, "certificateEnabled": bool, "offlineEnabled": bool}
 * (rows stored before offlineEnabled existed lack it: reads keep their values and treat it as true).
 * Fail-OPEN: a missing/invalid row or a read error means both switches are ON (the pre-switch
 * behaviour). Reads are cached briefly so the metric hot path does not query per report.
 * Takes an injected queryFn(text, params). Writes invalidate the cache.
 */

export const SETTING_KEY = 'backup_cert_alerts';
export const SETTING_KEYS = ['backupEnabled', 'certificateEnabled', 'offlineEnabled'];
// Keys that rows stored before 'offlineEnabled' existed (and legacy PUT bodies) may omit; they default to ON.
export const OPTIONAL_SETTING_KEYS = ['offlineEnabled'];
export const DEFAULT_SETTINGS = Object.freeze({ backupEnabled: true, certificateEnabled: true, offlineEnabled: true });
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
    if (!(k in input)) { if (!OPTIONAL_SETTING_KEYS.includes(k)) errors.push(`missing key: ${k}`); }
    else if (typeof input[k] !== 'boolean') errors.push(`${k} must be a boolean`);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, settings: Object.fromEntries(SETTING_KEYS.map((k) => [k, k in input ? input[k] : DEFAULT_SETTINGS[k]])) };
}

/** Uncached read; throws on query errors. Invalid stored value => defaults; a legacy 2-key row keeps its values. */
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
     VALUES ($1, $2::jsonb, 'alerts', 'Automatic alert switches (backup issues, certificate expiry, device offline).')
     ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
     RETURNING setting_value`,
    [SETTING_KEY, JSON.stringify(v.settings)]
  );
  resetSettingsCache();
  return { ok: true, value: parseJson(res.rows[0]?.setting_value) ?? v.settings };
}

// ---------------------------------------------------------------------------------------------
// Statistical alerting switch: system_settings key 'statistical_alerting'
//   {"enabled": bool, "sigmaWarn": 3, "sigmaCritical": 4, "sustainedMinutes": 15, "clientVisible": false}
// PUT accepts enabled + sigmaWarn + sigmaCritical only (3 <= sigmaWarn <= 6, sigmaWarn <= sigmaCritical <= 8);
// sustainedMinutes and clientVisible are preserved from the stored row (clientVisible is informational:
// visibility is decided by the internal alert_configurations row, migration 100). Fail-open like above.
// ---------------------------------------------------------------------------------------------

export const STAT_SETTING_KEY = 'statistical_alerting';
export const STAT_INPUT_KEYS = ['enabled', 'sigmaWarn', 'sigmaCritical'];
export const STAT_DEFAULTS = Object.freeze({ enabled: true, sigmaWarn: 3, sigmaCritical: 4, sustainedMinutes: 15, clientVisible: false });
export const SIGMA_WARN_RANGE = Object.freeze([3, 6]);
export const SIGMA_CRITICAL_MAX = 8;

let statCache = null;
export function resetStatSettingsCache() { statCache = null; }

export function validateStatInput(input) {
  if (!isPlainObject(input)) return { ok: false, errors: ['value must be an object'] };
  const errors = [];
  for (const k of Object.keys(input)) if (!STAT_INPUT_KEYS.includes(k)) errors.push(`unexpected key: ${k}`);
  for (const k of STAT_INPUT_KEYS) if (!(k in input)) errors.push(`missing key: ${k}`);
  if (errors.length) return { ok: false, errors };
  if (typeof input.enabled !== 'boolean') errors.push('enabled must be a boolean');
  const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!isNumber(input.sigmaWarn)) errors.push('sigmaWarn must be a number');
  else if (input.sigmaWarn < SIGMA_WARN_RANGE[0] || input.sigmaWarn > SIGMA_WARN_RANGE[1]) errors.push(`sigmaWarn must be between ${SIGMA_WARN_RANGE[0]} and ${SIGMA_WARN_RANGE[1]}`);
  if (!isNumber(input.sigmaCritical)) errors.push('sigmaCritical must be a number');
  else if (isNumber(input.sigmaWarn) && (input.sigmaCritical < input.sigmaWarn || input.sigmaCritical > SIGMA_CRITICAL_MAX)) {
    errors.push(`sigmaCritical must be between sigmaWarn and ${SIGMA_CRITICAL_MAX}`);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, settings: { enabled: input.enabled, sigmaWarn: input.sigmaWarn, sigmaCritical: input.sigmaCritical } };
}

// A stored row must be a complete, in-range object (merged over defaults for the preserved keys) or it is ignored.
const normalizeStoredStat = (raw) => {
  const stored = parseJson(raw);
  if (!isPlainObject(stored)) return { ...STAT_DEFAULTS };
  const v = validateStatInput({ enabled: stored.enabled, sigmaWarn: stored.sigmaWarn, sigmaCritical: stored.sigmaCritical });
  if (!v.ok) return { ...STAT_DEFAULTS };
  const sm = Number(stored.sustainedMinutes);
  return {
    ...v.settings,
    sustainedMinutes: Number.isFinite(sm) && sm >= 1 && sm <= 120 ? sm : STAT_DEFAULTS.sustainedMinutes,
    clientVisible: false,
  };
};

export async function readStatSettings(queryFn) {
  const res = await queryFn('SELECT setting_value FROM system_settings WHERE setting_key = $1', [STAT_SETTING_KEY]);
  if (!res.rows || !res.rows[0]) return { ...STAT_DEFAULTS };
  return normalizeStoredStat(res.rows[0].setting_value);
}

export async function getStatSettings(queryFn, now = Date.now()) {
  if (statCache && statCache.expires > now) return { ...statCache.value };
  try {
    const value = await readStatSettings(queryFn);
    statCache = { value, expires: now + CACHE_TTL_MS };
    return { ...value };
  } catch (err) {
    console.warn(`alertRuleSettings: statistical_alerting read failed, defaulting ON: ${err.message}`);
    return { ...STAT_DEFAULTS };
  }
}

export async function saveStatSettings(queryFn, input) {
  const v = validateStatInput(input);
  if (!v.ok) return v;
  const current = await readStatSettings(queryFn);
  const merged = { ...v.settings, sustainedMinutes: current.sustainedMinutes, clientVisible: false };
  const res = await queryFn(
    `INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
     VALUES ($1, $2::jsonb, 'alerts', 'Statistical alerting: enabled switch, sigma thresholds, sustainedMinutes.')
     ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
     RETURNING setting_value`,
    [STAT_SETTING_KEY, JSON.stringify(merged)]
  );
  resetStatSettingsCache();
  return { ok: true, value: normalizeStoredStat(res.rows[0]?.setting_value ?? merged) };
}

// ---------------------------------------------------------------------------------------------
// Alert escalation master switch: system_settings key 'alert_escalation' = {"enabled": bool}.
// Seeded OFF (migration 102). Unlike the switches above this one fails CLOSED: a missing/invalid
// row or a read error means OFF, because turning it on emails/SMSes staff.
// ---------------------------------------------------------------------------------------------

export const ESC_SETTING_KEY = 'alert_escalation';
export const ESC_DEFAULTS = Object.freeze({ enabled: false });

let escCache = null;
export function resetEscalationSettingsCache() { escCache = null; }

export function validateEscalationInput(input) {
  if (!isPlainObject(input)) return { ok: false, errors: ['value must be an object'] };
  const errors = [];
  for (const k of Object.keys(input)) if (k !== 'enabled') errors.push(`unexpected key: ${k}`);
  if (!('enabled' in input)) errors.push('missing key: enabled');
  else if (typeof input.enabled !== 'boolean') errors.push('enabled must be a boolean');
  if (errors.length) return { ok: false, errors };
  return { ok: true, settings: { enabled: input.enabled } };
}

export async function readEscalationSettings(queryFn) {
  const res = await queryFn('SELECT setting_value FROM system_settings WHERE setting_key = $1', [ESC_SETTING_KEY]);
  if (!res.rows || !res.rows[0]) return { ...ESC_DEFAULTS };
  const v = validateEscalationInput(parseJson(res.rows[0].setting_value));
  return v.ok ? v.settings : { ...ESC_DEFAULTS };
}

/** Cached read for the escalation worker. Never throws: errors fail CLOSED (OFF, not cached). */
export async function getEscalationSettings(queryFn, now = Date.now()) {
  if (escCache && escCache.expires > now) return { ...escCache.value };
  try {
    const value = await readEscalationSettings(queryFn);
    escCache = { value, expires: now + CACHE_TTL_MS };
    return { ...value };
  } catch (err) {
    console.warn(`alertRuleSettings: alert_escalation read failed, treating escalation as OFF: ${err.message}`);
    return { ...ESC_DEFAULTS };
  }
}

export async function saveEscalationSettings(queryFn, input) {
  const v = validateEscalationInput(input);
  if (!v.ok) return v;
  const res = await queryFn(
    `INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
     VALUES ($1, $2::jsonb, 'alerts', 'Alert escalation master switch: enabled runs escalation policies (emails/SMS staff). Default off.')
     ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
     RETURNING setting_value`,
    [ESC_SETTING_KEY, JSON.stringify(v.settings)]
  );
  resetEscalationSettingsCache();
  const stored = validateEscalationInput(parseJson(res.rows[0]?.setting_value));
  return { ok: true, value: stored.ok ? stored.settings : v.settings };
}
