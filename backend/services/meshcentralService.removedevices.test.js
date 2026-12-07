import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Regression: removeDeviceByName sent the non-existent action 'removedevice', which MeshCentral
// ignores, so soft-deleted devices lingered in MeshCentral. The real action is 'removedevices'
// (plural, meshuser.js). The service opens a live websocket, so this guards the wire action at
// source level rather than exercising a socket.
test('removeDeviceByName sends the plural removedevices action', () => {
  const src = readFileSync(new URL('./meshcentralService.js', import.meta.url), 'utf8');
  assert.match(src, /action: 'removedevices', nodeids:/);
  assert.doesNotMatch(src, /action: 'removedevice'[^s]/);
});
