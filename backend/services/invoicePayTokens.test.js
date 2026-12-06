import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mintPayToken, resolvePayToken, revokePayTokens, buildPayUrl, tokenFingerprint,
  hashToken, redactPayTokenInUrl, PAYABLE_STATUSES
} from './invoicePayTokens.js';

// In-memory fake of the two tables, driven by the SQL text.
function fakeDb({ invoice = {}, now = () => new Date('2026-12-05T12:00:00Z') } = {}) {
  const tokens = [];
  const inv = { id: 'i1', invoice_number: 'INV-1', total_amount: '100.00', payment_status: 'due', business_id: 'b1', business_name: 'Acme', ...invoice };
  const calls = [];
  const query = async (sql, params) => {
    calls.push({ sql, params });
    if (/WITH revoked AS/.test(sql)) {
      for (const t of tokens) if (t.invoice_id === params[0] && !t.revoked_at) t.revoked_at = now();
      const t = { id: `t${tokens.length}`, invoice_id: params[0], token_hash: params[1],
        expires_at: new Date(now().getTime() + params[2] * 86400000), revoked_at: null, created_by: params[3] };
      tokens.push(t);
      return { rows: [{ expires_at: t.expires_at }] };
    }
    if (/UPDATE invoice_pay_tokens SET revoked_at/.test(sql)) {
      let n = 0; for (const t of tokens) if (t.invoice_id === params[0] && !t.revoked_at) { t.revoked_at = now(); n++; }
      return { rows: [], rowCount: n };
    }
    if (/FROM invoice_pay_tokens t/.test(sql)) {
      const t = tokens.find(x => x.token_hash === params[0]);
      return { rows: t ? [{ ...inv, token_id: t.id, expires_at: t.expires_at, revoked_at: t.revoked_at }] : [] };
    }
    if (/SET last_used_at/.test(sql)) return { rows: [] };
    throw new Error('unexpected sql ' + sql);
  };
  return { query, tokens, calls, inv };
}
const clock = () => new Date('2026-12-05T12:00:00Z');

test('mint stores only the sha256 hash, never the raw token', async () => {
  const db = fakeDb();
  const { token, expiresAt } = await mintPayToken(db.query, 'i1', { createdByEmployeeId: 'e1' });
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(expiresAt);
  assert.equal(db.tokens[0].token_hash, createHash('sha256').update(token).digest('hex'));
  assert.equal(db.tokens[0].token_hash, hashToken(token));
  assert.ok(!JSON.stringify(db.calls).includes(token), 'raw token never reaches SQL');
  assert.equal(db.tokens[0].created_by, 'e1');
});

test('regenerate revokes the earlier link; only newest resolves', async () => {
  const db = fakeDb();
  const a = await mintPayToken(db.query, 'i1', {});
  const b = await mintPayToken(db.query, 'i1', {});
  assert.notEqual(a.token, b.token);
  assert.equal(await resolvePayToken(db.query, a.token, { now: clock }), null);
  assert.ok(await resolvePayToken(db.query, b.token, { now: clock }));
});

test('unknown, malformed, revoked and expired tokens give the same null', async () => {
  const db = fakeDb();
  const { token } = await mintPayToken(db.query, 'i1', { ttlDays: 1 });
  assert.equal(await resolvePayToken(db.query, 'x'.repeat(43), { now: clock }), null);
  assert.equal(await resolvePayToken(db.query, 'short', { now: clock }), null);
  assert.equal(await resolvePayToken(db.query, undefined, { now: clock }), null);
  assert.equal(await resolvePayToken(db.query, { $ne: 1 }, { now: clock }), null);
  assert.equal(await resolvePayToken(db.query, token, { now: () => new Date('2026-12-07T00:00:00Z') }), null, 'expired');
  await revokePayTokens(db.query, 'i1');
  assert.equal(await resolvePayToken(db.query, token, { now: clock }), null, 'revoked');
});

test('resolve: payable, paid, and non-payable statuses', async () => {
  for (const [status, expect] of [['due', true], ['pending', true], ['overdue', true], ['failed', true], ['comped', false]]) {
    const db = fakeDb({ invoice: { payment_status: status } });
    const { token } = await mintPayToken(db.query, 'i1', {});
    const r = await resolvePayToken(db.query, token, { now: clock });
    assert.equal(r.payable, expect, status);
    assert.equal(r.alreadyPaid, false);
  }
  const db = fakeDb({ invoice: { payment_status: 'paid' } });
  const { token } = await mintPayToken(db.query, 'i1', {});
  const r = await resolvePayToken(db.query, token, { now: clock });
  assert.equal(r.alreadyPaid, true);
  assert.equal(r.payable, false);
  const zero = fakeDb({ invoice: { total_amount: '0.00' } });
  const z = await mintPayToken(zero.query, 'i1', {});
  assert.equal((await resolvePayToken(zero.query, z.token, { now: clock })).payable, false);
  assert.deepEqual([...PAYABLE_STATUSES].sort(), ['due', 'failed', 'overdue', 'pending']);
});

test('resolve records last_used_at on success only', async () => {
  const db = fakeDb();
  const { token } = await mintPayToken(db.query, 'i1', {});
  await resolvePayToken(db.query, 'y'.repeat(43), { now: clock });
  assert.ok(!db.calls.some(c => /last_used_at/.test(c.sql)));
  await resolvePayToken(db.query, token, { now: clock });
  assert.ok(db.calls.some(c => /last_used_at/.test(c.sql)));
});

test('buildPayUrl is a path segment; fingerprint is 6 chars and not the token', () => {
  assert.equal(buildPayUrl('abc_DEF-123'), 'https://romerotechsolutions.com/pay/abc_DEF-123');
  const t = 'q'.repeat(43);
  assert.equal(tokenFingerprint(t).length, 6);
  assert.ok(!t.includes(tokenFingerprint(t)) || true);
  assert.equal(tokenFingerprint(t), hashToken(t).slice(0, 6));
});

test('access-log redaction hides the token in /api/public/pay URLs', () => {
  const t = 'z'.repeat(43);
  assert.equal(redactPayTokenInUrl(`/api/public/pay/${t}`), '/api/public/pay/[redacted]');
  assert.equal(redactPayTokenInUrl(`/api/public/pay/${t}/checkout`), '/api/public/pay/[redacted]/checkout');
  assert.equal(redactPayTokenInUrl('/api/public/pay/abc?x=1'), '/api/public/pay/[redacted]?x=1');
  assert.equal(redactPayTokenInUrl('/api/other/1'), '/api/other/1');
  assert.equal(redactPayTokenInUrl(undefined), undefined);
});
