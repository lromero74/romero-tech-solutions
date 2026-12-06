import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrustedDeviceUserType } from './trustedDevices.js';

// req.user.userType is set by authMiddleware from the database (employees table first, then users);
// the email domain is never consulted.
test('staff mount: an employee with a gmail address is registered/checked as employee', () => {
  const req = { baseUrl: '/api/trusted-devices', session: { userEmail: 'owner@gmail.com' }, user: { userType: 'employee' } };
  assert.equal(resolveTrustedDeviceUserType(req), 'employee');
});

test('staff mount: a client with any email stays client, even an @romerotechsolutions.com one', () => {
  for (const email of ['c@example.com', 'c@romerotechsolutions.com']) {
    const req = { baseUrl: '/api/trusted-devices', session: { userEmail: email }, user: { userType: 'client' } };
    assert.equal(resolveTrustedDeviceUserType(req), 'client', email);
  }
});

test('staff mount: missing identity fails closed to client', () => {
  assert.equal(resolveTrustedDeviceUserType({ baseUrl: '/api/trusted-devices', session: { userEmail: 'a@romerotechsolutions.com' } }), 'client');
  assert.equal(resolveTrustedDeviceUserType({ baseUrl: '/api/trusted-devices', user: {} }), 'client');
  assert.equal(resolveTrustedDeviceUserType({ baseUrl: '/api/trusted-devices', user: { userType: 'EMPLOYEE' } }), 'client');
});

test('client mount is always client, whatever the identity', () => {
  const req = { baseUrl: '/api/client/trusted-devices', session: { userEmail: 'e@romerotechsolutions.com' }, user: { userType: 'employee' } };
  assert.equal(resolveTrustedDeviceUserType(req), 'client');
  assert.equal(resolveTrustedDeviceUserType({ baseUrl: '/api/client/trusted-devices', user: { userType: 'client' } }), 'client');
});
