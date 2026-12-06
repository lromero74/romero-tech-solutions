import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSettingsInput, readSettings, getSettings, saveSettings, resetSettingsCache,
  DEFAULT_SETTINGS, CACHE_TTL_MS, SETTING_KEY,
} from './alertRuleSettings.js';
import { processBackupMetric, processCertificatePayload } from './backupCertAlerts.js';

beforeEach(() => resetSettingsCache());
const quiet = async (fn) => { const o = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = o; } };

test('defaults are both ON', () => {
  assert.deepEqual({ ...DEFAULT_SETTINGS }, { backupEnabled: true, certificateEnabled: true });
});

test('validation: strict booleans, unknown/missing keys and non-objects rejected', () => {
  assert.equal(validateSettingsInput({ backupEnabled: false, certificateEnabled: true }).ok, true);
  for (const bad of [null, [], 'x', 5, {}, { backupEnabled: true }, { backupEnabled: 'true', certificateEnabled: true },
    { backupEnabled: 1, certificateEnabled: true }, { backupEnabled: true, certificateEnabled: true, extra: 1 }]) {
    assert.equal(validateSettingsInput(bad).ok, false, JSON.stringify(bad));
  }
  const out = validateSettingsInput({ backupEnabled: true, certificateEnabled: false });
  assert.deepEqual(out.settings, { backupEnabled: true, certificateEnabled: false });
});

test('readSettings: missing row / invalid stored value => defaults; stored value honoured (object or JSON string)', async () => {
  assert.deepEqual(await readSettings(async () => ({ rows: [] })), DEFAULT_SETTINGS);
  assert.deepEqual(await readSettings(async () => ({ rows: [{ setting_value: { backupEnabled: 'no' } }] })), DEFAULT_SETTINGS);
  assert.deepEqual(await readSettings(async () => ({ rows: [{ setting_value: '{bad' }] })), DEFAULT_SETTINGS);
  const stored = { backupEnabled: false, certificateEnabled: true };
  assert.deepEqual(await readSettings(async () => ({ rows: [{ setting_value: stored }] })), stored);
  assert.deepEqual(await readSettings(async () => ({ rows: [{ setting_value: JSON.stringify(stored) }] })), stored);
});

test('getSettings caches for the TTL, then re-reads; save invalidates', async () => {
  let calls = 0; let val = { backupEnabled: false, certificateEnabled: true };
  const q = async (sql, params) => {
    if (/INSERT/.test(sql)) { val = JSON.parse(params[1]); return { rows: [{ setting_value: val }] }; }
    calls++; return { rows: [{ setting_value: val }] };
  };
  assert.equal((await getSettings(q, 1000)).backupEnabled, false);
  assert.equal((await getSettings(q, 1000 + CACHE_TTL_MS - 1)).backupEnabled, false);
  assert.equal(calls, 1);
  assert.equal((await getSettings(q, 1000 + CACHE_TTL_MS)).backupEnabled, false);
  assert.equal(calls, 2);
  const saved = await saveSettings(q, { backupEnabled: true, certificateEnabled: true });
  assert.equal(saved.ok, true);
  assert.equal((await getSettings(q, 1000 + CACHE_TTL_MS)).backupEnabled, true); // not served stale
  assert.equal(calls, 3);
});

test('saveSettings rejects invalid input without touching the DB; uses the right key', async () => {
  let called = false;
  const bad = await saveSettings(async () => { called = true; return { rows: [] }; }, { backupEnabled: 'x' });
  assert.equal(bad.ok, false); assert.equal(called, false);
  let params;
  await saveSettings(async (s, p) => { params = p; return { rows: [] }; }, { backupEnabled: true, certificateEnabled: false });
  assert.equal(params[0], SETTING_KEY);
});

test('fail-open: a read error yields defaults (both ON), warns, and is not cached', async () => {
  let n = 0;
  const q = async () => { n++; if (n === 1) throw new Error('db down'); return { rows: [{ setting_value: { backupEnabled: false, certificateEnabled: false } }] }; };
  const first = await quiet(() => getSettings(q, 5));
  assert.deepEqual(first, DEFAULT_SETTINGS);
  assert.equal((await getSettings(q, 6)).backupEnabled, false); // recovered immediately
});

// --- the switches really gate the alerts -----------------------------------
const NOW = new Date('2026-12-06T00:00:00Z');
const cert = { subject: 'x', serial_number: '9', not_after: new Date(NOW.getTime() + 3 * 86400000).toISOString() };
const mkDeps = (settings) => {
  const fired = [];
  return { fired, settings, getSettings: async () => ({ ...settings }), query: async () => ({ rows: [] }),
    fire: async (i) => { fired.push(i); return { fired: true, alertHistoryId: fired.length }; } };
};
const bArgs = { agent_device_id: 'a', business_id: 'b', device_name: 'd', metric: { backups_with_issues: 1 } };
const cArgs = { agent_device_id: 'a', business_id: 'b', device_name: 'd', now: NOW, payload: { certs: [cert] } };

test('backup switch off prevents the alert; on restores it', async () => {
  const deps = mkDeps({ backupEnabled: false, certificateEnabled: true });
  assert.equal((await processBackupMetric(bArgs, deps)).length, 0);
  assert.equal(deps.fired.length, 0);
  deps.settings.backupEnabled = true;
  assert.equal((await processBackupMetric(bArgs, deps)).length, 1);
  assert.equal(deps.fired.length, 1);
});

test('certificate switch off prevents alerts; on restores them; independent of backup switch', async () => {
  const deps = mkDeps({ backupEnabled: true, certificateEnabled: false });
  assert.equal((await processCertificatePayload(cArgs, deps)).length, 0);
  assert.equal(deps.fired.length, 0);
  assert.equal((await processBackupMetric(bArgs, deps)).length, 1); // backup unaffected
  deps.settings.certificateEnabled = true;
  assert.equal((await processCertificatePayload(cArgs, deps)).length, 1);
});

test('without an injected getSettings, the DB-backed (cached) setting gates the alert', async () => {
  const fired = [];
  const q = async (sql) => (/system_settings/.test(sql)
    ? { rows: [{ setting_value: { backupEnabled: false, certificateEnabled: true } }] } : { rows: [] });
  const deps = { query: q, fire: async (i) => { fired.push(i); return { fired: true }; } };
  assert.equal((await processBackupMetric(bArgs, deps)).length, 0);
  assert.equal((await processCertificatePayload(cArgs, deps)).length, 1);
});
