/**
 * Guard: every relative dynamic import() in routes/auth/*.js must resolve to a real file.
 * Regression for v1.109.29, where `await import('../utils/trustedDeviceUtils.js')` (a path valid
 * before the files moved into routes/auth/) made /trusted-device-login and the session
 * trusted-device check throw ERR_MODULE_NOT_FOUND, so "remember this device" never skipped MFA.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));

test('relative dynamic imports in routes/auth resolve to existing files', () => {
  const missing = [];
  let checked = 0;
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js') && !n.endsWith('.test.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      checked++;
      if (!fs.existsSync(path.resolve(dir, m[1]))) missing.push(`${f}: ${m[1]}`);
    }
  }
  assert.ok(checked > 0, 'expected to find dynamic imports to check');
  assert.deepEqual(missing, []);
});
