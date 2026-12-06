import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
const { recordReferralForSignup, hashReferralIp } = await import('./emailVerification.js');
import crypto from 'node:crypto';

const base = { queryFn: async () => ({ rows: [] }), userId: 'u1', businessId: 'b1', email: 'a@b.com', phone: '555', ip: '203.0.113.9' };

test('a valid code is recorded with a hashed (never raw) IP', async () => {
  let got;
  const r = await recordReferralForSignup({ ...base, rawCode: 'ABCD2345' }, { record: async (_q, p) => { got = p; return { recorded: true, referralId: 'r1' }; } });
  assert.equal(r.recorded, true);
  assert.equal(got.referredUserId, 'u1');
  assert.equal(got.referredBusinessId, 'b1');
  assert.equal(got.rawCode, 'ABCD2345');
  assert.match(got.ipHash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(got).includes('203.0.113.9'));
  assert.equal(got.ipHash, crypto.createHash('sha256').update(`${process.env.REFERRAL_IP_SALT || 'rts-referral-ip-salt-v1'}203.0.113.9`).digest('hex'));
});

test('an invalid or unknown code resolves quietly (signup unaffected)', async () => {
  const r = await recordReferralForSignup({ ...base, rawCode: 'nope' }, { record: async () => ({ recorded: false, reason: 'invalid_code' }) });
  assert.equal(r.recorded, false);
});

test('no code supplied: the referral service is never called', async () => {
  let called = false;
  for (const rawCode of [undefined, null, '', '   ', 42]) {
    await recordReferralForSignup({ ...base, rawCode }, { record: async () => { called = true; } });
  }
  assert.equal(called, false);
});

test('a referral failure never throws', async () => {
  const warn = mock.method(console, 'warn', () => {});
  try {
    const r = await recordReferralForSignup({ ...base, rawCode: 'ABCD2345' }, { record: async () => { throw new Error('db down'); } });
    assert.equal(r, null);
  } finally { warn.mock.restore(); }
});

test('hashReferralIp is null without an IP and salt-dependent', () => {
  assert.equal(hashReferralIp(''), null);
  assert.notEqual(hashReferralIp('1.1.1.1', 'a'), hashReferralIp('1.1.1.1', 'b'));
});
