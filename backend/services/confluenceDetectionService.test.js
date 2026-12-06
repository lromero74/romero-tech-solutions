// Regression guard for confluenceDetectionService.js — source-lint style.
//
// Bug (2026-07-04): detectAndCreateAlerts() called
// alertConfigService.getAllConfigurations(), which does not exist (the real
// method is getAllConfigs()). Every confluence-detection run threw
// "TypeError: alertConfigService.getAllConfigurations is not a function"
// (~55×/hour in prod) — the whole feature was silently dead. This pins every
// alertConfigService.<method>() call in this file to a method that actually
// exists on AlertConfigService, so a method-name typo can't ship again.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, 'confluenceDetectionService.js'), 'utf8');
const SVC = readFileSync(join(here, 'alertConfigService.js'), 'utf8');

test('does not reference the non-existent getAllConfigurations', () => {
  assert.ok(!/getAllConfigurations/.test(SRC),
    "getAllConfigurations() does not exist on AlertConfigService — use getAllConfigs()");
});

test('every alertConfigService.<method>() call resolves to a real method', () => {
  // Method names defined on AlertConfigService (async foo( ... ) or foo( ... ) {)
  const defined = new Set(
    [...SVC.matchAll(/^\s*(?:async\s+)?([a-zA-Z_][\w]*)\s*\(/gm)].map(m => m[1])
  );
  // Every alertConfigService.X( call site in the confluence service.
  const called = [...SRC.matchAll(/alertConfigService\.([a-zA-Z_][\w]*)\s*\(/g)].map(m => m[1]);
  assert.ok(called.length > 0, 'expected at least one alertConfigService call to verify');
  for (const name of called) {
    assert.ok(defined.has(name),
      `alertConfigService.${name}() is called but not defined on AlertConfigService`);
  }
});

// ---- Oscillator alerts are retired: disabled configs must create no alert records ----
import { detectAndCreateAlerts } from './confluenceDetectionService.js';

const oscillatorConfig = (alert_type, enabled) => ({
  id: 1, alert_name: `Osc ${alert_type}`, alert_type, enabled,
  min_indicator_count: 1, require_extreme_for_single: true,
  rsi_thresholds: { enabled: true }, notify_email: false, notify_dashboard: true, notify_websocket: true,
});
const extremeIndicators = () => ({
  rsi: { signal: 'high_extreme', value: 95 }, stochastic: { signal: 'neutral' }, williamsR: { signal: 'neutral' },
  macd: { signal: 'neutral' }, roc: { signal: 'neutral' }, atr: { signal: 'neutral' },
});

test('metric that WOULD fire oscillator alerts creates none when the oscillator configs are disabled', async () => {
  const saved = [];
  const deps = (enabled) => ({
    getAllConfigs: async () => ['high_utilization', 'low_utilization', 'rising_trend', 'declining_trend', 'volatility_spike']
      .map((t) => oscillatorConfig(t, enabled)),
    calculateIndicators: async () => extremeIndicators(),
    alertHistoryService: { hasRecentSimilarAlert: async () => false, saveAlert: async (a) => { saved.push(a); return { id: saved.length }; } },
  });
  const control = await detectAndCreateAlerts('agent-1', { cpu_percent: 99 }, deps(true));
  assert.ok(control.length > 0 && saved.length > 0, 'control: enabled config must fire (otherwise this test proves nothing)');
  saved.length = 0;
  const disabled = await detectAndCreateAlerts('agent-1', { cpu_percent: 99 }, deps(false));
  assert.deepEqual(disabled, []);
  assert.equal(saved.length, 0);
});
