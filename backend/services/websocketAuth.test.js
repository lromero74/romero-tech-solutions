import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSocketSessionToken } from './websocketService.js';

const socketWithCookie = (cookie) => ({ handshake: { headers: { cookie } } });

test('prefers the payload token over the handshake cookie', () => {
  const token = resolveSocketSessionToken(
    { sessionToken: 'payload-token' },
    socketWithCookie('sessionToken=cookie-token')
  );
  assert.equal(token, 'payload-token');
});

test('falls back to the handshake sessionToken cookie when payload has none', () => {
  const token = resolveSocketSessionToken(
    {},
    socketWithCookie('other=1; sessionToken=cookie-token; theme=dark')
  );
  assert.equal(token, 'cookie-token');
});

test('handles a missing payload entirely via the handshake cookie', () => {
  const token = resolveSocketSessionToken(undefined, socketWithCookie('sessionToken=abc123'));
  assert.equal(token, 'abc123');
});

test('returns null when neither payload nor cookie carries a token', () => {
  assert.equal(resolveSocketSessionToken({}, socketWithCookie('other=1')), null);
  assert.equal(resolveSocketSessionToken({}, {}), null);
  assert.equal(resolveSocketSessionToken(undefined, undefined), null);
});

test('ignores malformed cookie headers instead of throwing', () => {
  assert.equal(resolveSocketSessionToken({}, socketWithCookie(';;;')), null);
  assert.equal(resolveSocketSessionToken({}, socketWithCookie(42)), null);
});
