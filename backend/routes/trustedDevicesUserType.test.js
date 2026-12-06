import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrustedDeviceUserType } from './trustedDevices.js';

test('staff mount keeps the email-domain heuristic', () => {
  const staff = { baseUrl: '/api/trusted-devices', session: { userEmail: 'a@romerotechsolutions.com' }, user: { userType: 'client' } };
  assert.equal(resolveTrustedDeviceUserType(staff), 'employee');
  const other = { baseUrl: '/api/trusted-devices', session: { userEmail: 'a@example.com' }, user: { userType: 'employee' } };
  assert.equal(resolveTrustedDeviceUserType(other), 'client');
  assert.equal(resolveTrustedDeviceUserType({ baseUrl: '/api/trusted-devices', session: {} }), 'client');
});

test('client mount uses the authoritative req.user.userType, ignoring the email domain', () => {
  const req = { baseUrl: '/api/client/trusted-devices', session: { userEmail: 'c@romerotechsolutions.com' }, user: { userType: 'client' } };
  assert.equal(resolveTrustedDeviceUserType(req), 'client');
});

test('client mount without a client userType fails closed to client scope', () => {
  const req = { baseUrl: '/api/client/trusted-devices', session: { userEmail: 'e@romerotechsolutions.com' }, user: { userType: 'employee' } };
  assert.equal(resolveTrustedDeviceUserType(req), 'client');
});
