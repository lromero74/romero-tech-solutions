// Pass-2 sweep, Medium: the frontend connects with withCredentials:true and
// authenticates cookie-only, so the socket.io server must allow credentialed
// cross-origin handshakes or the session cookie never arrives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { websocketService } from './websocketService.js';

test('socket.io server allows credentialed CORS handshakes', () => {
  const server = http.createServer();
  try {
    websocketService.initialize(server);
    assert.equal(
      websocketService.io?.opts?.cors?.credentials,
      true,
      'cors.credentials must be true for the withCredentials polling handshake'
    );
  } finally {
    websocketService.io?.close();
    websocketService.io = null;
    server.close();
  }
});
