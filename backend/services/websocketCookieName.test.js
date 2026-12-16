// Adversarial review blocker 1: the socket handshake resolver hardcoded the
// literal `sessionToken` cookie, so production's `__Host-sessionToken`
// cookie would never match and cookie-only socket auth would fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSocketSessionToken } from './websocketService.js';

const socketWith = (cookie) => ({ handshake: { headers: { cookie } } });

test('socket handshake resolves the dev session cookie name', () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    assert.equal(
      resolveSocketSessionToken({}, socketWith('sessionToken=abc123')),
      'abc123'
    );
  } finally {
    process.env.NODE_ENV = prev;
  }
});

test('socket handshake resolves the production __Host- cookie name', () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(
      resolveSocketSessionToken({}, socketWith('__Host-sessionToken=abc123')),
      'abc123'
    );
    assert.equal(resolveSocketSessionToken({}, socketWith('sessionToken=abc123')), null);
  } finally {
    process.env.NODE_ENV = prev;
  }
});

test('explicit payload token still wins over the cookie', () => {
  assert.equal(
    resolveSocketSessionToken({ sessionToken: 'payload' }, socketWith('sessionToken=cookie')),
    'payload'
  );
});
