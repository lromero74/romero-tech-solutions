/**
 * Trusted-device token tests. The DB is replaced by a small in-memory fake that implements the
 * semantics of the SQL used by trustedDeviceUtils (match on user_id + user_type + token hash,
 * not revoked, not expired). It does NOT execute the real SQL; see the report for that limit.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateDeviceToken,
  hashDeviceToken,
  getTrustedDeviceCookieName,
  getTrustedDeviceCookieOptions,
  getDeviceTokenFromRequest,
  parseDeviceTokens,
  buildDeviceTokenCookieValue,
  registerTrustedDevice,
  checkTrustedDevice,
  revokeTrustedDevice,
  revokeAllTrustedDevices,
  findUserByEmailForTrust,
  revokeTrustedDevicesOnCredentialChange,
  shouldRequireMFA
} from './trustedDeviceUtils.js';

const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');

function makeFakeDb(rows = []) {
  const calls = [];
  let nextId = 1;
  const query = async (sql, params) => {
    calls.push({ sql, params });
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s.startsWith('SELECT id, device_name')) {
      const [uid, type, hashes] = params;
      assert.ok(Array.isArray(hashes), 'token hashes must be passed as an array');
      assert.ok(s.includes('ANY($3::text[])'));
      const now = Date.now();
      return { rows: rows.filter(r => r.user_id === uid && r.user_type === type &&
        hashes.includes(r.device_token_hash) && !r.revoked && r.expires_at.getTime() > now).slice(0, 1) };
    }
    if (s.startsWith('UPDATE trusted_devices SET last_used')) {
      const r = rows.find(x => x.id === params[0]); if (r) r.last_used = new Date();
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith('UPDATE trusted_devices SET device_name')) {
      const [hashes, uid, type, name, , shared, exp] = params;
      assert.ok(Array.isArray(hashes));
      const r = rows.find(x => hashes.includes(x.device_token_hash) && x.user_id === uid && x.user_type === type && !x.revoked);
      if (!r) return { rows: [] };
      Object.assign(r, { device_name: name, is_shared_device: shared, expires_at: exp });
      return { rows: [r] };
    }
    if (s.startsWith('INSERT INTO trusted_devices')) {
      const [uid, type, fp, name, , shared, exp, hash] = params;
      let r = rows.find(x => x.user_id === uid && x.user_type === type && x.device_fingerprint === fp);
      if (r) Object.assign(r, { device_name: name, is_shared_device: shared, expires_at: exp, device_token_hash: hash, revoked: false });
      else { r = { id: nextId++, user_id: uid, user_type: type, device_fingerprint: fp, device_name: name, is_shared_device: shared, expires_at: exp, device_token_hash: hash, revoked: false }; rows.push(r); }
      return { rows: [r] };
    }
    if (s.includes('SET revoked = TRUE') && s.includes('WHERE id = $1')) {
      const [id, uid, type] = params;
      const r = rows.find(x => x.id === id && x.user_id === uid && x.user_type === type);
      if (r) r.revoked = true;
      return { rows: r ? [{ device_name: r.device_name }] : [] };
    }
    if (s.includes('SET revoked = TRUE') && s.includes('WHERE user_id = $1')) {
      const [uid, type] = params; let n = 0;
      rows.filter(x => x.user_id === uid && x.user_type === type && !x.revoked).forEach(x => { x.revoked = true; n++; });
      return { rows: [], rowCount: n };
    }
    throw new Error(`unexpected SQL in fake: ${s.slice(0, 60)}`);
  };
  return { rows, calls, query };
}

const future = () => new Date(Date.now() + 86400000);
const past = () => new Date(Date.now() - 86400000);

test('generateDeviceToken yields 43-char base64url tokens, unique; hash is sha256 hex', () => {
  const a = generateDeviceToken(); const b = generateDeviceToken();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  assert.equal(hashDeviceToken(a), sha(a));
  assert.match(hashDeviceToken(a), /^[a-f0-9]{64}$/);
});

test('cookie name and flags: production vs dev', () => {
  assert.equal(getTrustedDeviceCookieName('production'), '__Host-rts_td');
  assert.equal(getTrustedDeviceCookieName('development'), 'rts_td');
  const prod = getTrustedDeviceCookieOptions(30, 'production');
  assert.deepEqual(prod, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 30 * 86400000 });
  assert.ok(!('domain' in prod), '__Host- cookies must not set Domain');
  const dev = getTrustedDeviceCookieOptions(7, 'development');
  assert.equal(dev.secure, false);
  assert.equal(dev.httpOnly, true);
  assert.equal(dev.maxAge, 7 * 86400000);
});

test('getDeviceTokenFromRequest returns validated token arrays only', () => {
  const name = getTrustedDeviceCookieName();
  const [t1, t2] = [generateDeviceToken(), generateDeviceToken()];
  assert.deepEqual(getDeviceTokenFromRequest({ cookies: { [name]: t1 } }), [t1]);
  assert.deepEqual(getDeviceTokenFromRequest({ cookies: { [name]: `${t1}.${t2}` } }), [t1, t2]);
  assert.deepEqual(getDeviceTokenFromRequest({ cookies: {} }), []);
  assert.deepEqual(getDeviceTokenFromRequest({}), []);
  assert.deepEqual(getDeviceTokenFromRequest({ cookies: { [name]: 'short' } }), []);
  assert.deepEqual(getDeviceTokenFromRequest({ cookies: { [name]: [t1] } }), [t1]);
  assert.deepEqual(getDeviceTokenFromRequest({ cookies: { [name]: `junk.${t1}..${t2}.${t1}x` } }), [t1, t2], 'malformed parts dropped');
  assert.deepEqual(getDeviceTokenFromRequest({ cookies: { [name]: `${t1}' OR 1=1--` } }), []);
});

test('cookie list is capped at 5, newest last, oldest evicted, user token moved to end', () => {
  const t = Array.from({ length: 6 }, generateDeviceToken);
  let v = '';
  for (let i = 0; i < 5; i++) v = buildDeviceTokenCookieValue(v, t[i]);
  assert.deepEqual(parseDeviceTokens(v), t.slice(0, 5));
  v = buildDeviceTokenCookieValue(v, t[5]);
  assert.deepEqual(parseDeviceTokens(v), t.slice(1));
  v = buildDeviceTokenCookieValue(v, t[2]);
  assert.deepEqual(parseDeviceTokens(v), [t[1], t[3], t[4], t[5], t[2]]);
  assert.deepEqual(parseDeviceTokens(`${t.join('.')}`).length, 5);
});

test('injection-looking cookie never reaches the DB', async () => {
  const db = makeFakeDb();
  const name = getTrustedDeviceCookieName();
  const evil = { cookies: { [name]: "'; DROP TABLE trusted_devices;--" } };
  assert.equal(await checkTrustedDevice('u1', 'employee', getDeviceTokenFromRequest(evil), db.query), null);
  assert.equal(db.calls.length, 0);
});

test('one browser, two accounts (employee + client): both stay trusted after the second registration', async () => {
  const db = makeFakeDb();
  const emp = await registerTrustedDevice('u1', 'employee', '1'.repeat(64), 'Safari', {}, false, 30, [], db.query);
  let cookie = buildDeviceTokenCookieValue([], emp.deviceToken);
  const cli = await registerTrustedDevice('u9', 'client', '1'.repeat(64), 'Safari', {}, false, 30, parseDeviceTokens(cookie), db.query);
  cookie = buildDeviceTokenCookieValue(parseDeviceTokens(cookie), cli.deviceToken);
  assert.notEqual(emp.deviceToken, cli.deviceToken);
  const held = parseDeviceTokens(cookie);
  assert.ok(await checkTrustedDevice('u1', 'employee', held, db.query));
  assert.ok(await checkTrustedDevice('u9', 'client', held, db.query));
  assert.equal(await checkTrustedDevice('u1', 'client', held, db.query), null);
  assert.equal(await checkTrustedDevice('u9', 'employee', held, db.query), null);
  // re-registering the employee keeps its token and does not disturb the client
  const again = await registerTrustedDevice('u1', 'employee', '2'.repeat(64), 'Safari 2', {}, false, 30, held, db.query);
  assert.equal(again.deviceToken, emp.deviceToken);
  assert.equal(db.rows.length, 2);
});

test('register stores ONLY the hash of the returned token; raw token is not in any query param', async () => {
  const db = makeFakeDb();
  const res = await registerTrustedDevice('u1', 'employee', 'f'.repeat(64), 'Chrome', { ua: 'x' }, false, 30, [], db.query);
  assert.match(res.deviceToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(db.rows[0].device_token_hash, sha(res.deviceToken));
  for (const c of db.calls) assert.ok(!JSON.stringify(c.params).includes(res.deviceToken));
});

test('login check: valid matching token trusts and bumps last_used', async () => {
  const db = makeFakeDb();
  const { deviceToken } = await registerTrustedDevice('u1', 'employee', 'f'.repeat(64), 'Chrome', {}, false, 30, [], db.query);
  const dev = await checkTrustedDevice('u1', 'employee', deviceToken, db.query);
  assert.ok(dev);
  assert.ok(db.calls.some(c => c.sql.includes('SET last_used')));
});

test('missing / wrong user / wrong user_type / revoked / expired => not trusted', async () => {
  const db = makeFakeDb();
  const { deviceToken, id } = await registerTrustedDevice('u1', 'employee', 'f'.repeat(64), 'Chrome', {}, false, 30, [], db.query);
  assert.equal(await checkTrustedDevice('u1', 'employee', null, db.query), null);
  assert.equal(await checkTrustedDevice('u1', 'employee', undefined, db.query), null);
  assert.equal(await checkTrustedDevice('u2', 'employee', deviceToken, db.query), null, 'wrong user');
  assert.equal(await checkTrustedDevice('u1', 'client', deviceToken, db.query), null, 'wrong user_type');
  assert.equal(await checkTrustedDevice('u1', 'employee', generateDeviceToken(), db.query), null, 'unknown token');
  db.rows[0].expires_at = past();
  assert.equal(await checkTrustedDevice('u1', 'employee', deviceToken, db.query), null, 'expired');
  db.rows[0].expires_at = future();
  assert.ok(await checkTrustedDevice('u1', 'employee', deviceToken, db.query));
  assert.equal(await revokeTrustedDevice(id, 'u1', 'employee', db.query), true);
  assert.equal(await checkTrustedDevice('u1', 'employee', deviceToken, db.query), null, 'revoked');
});

test('legacy fingerprint-only row (no token hash) never skips MFA, even when the fingerprint is presented', async () => {
  const fp = 'a'.repeat(64);
  const db = makeFakeDb([{ id: 9, user_id: 'u1', user_type: 'employee', device_fingerprint: fp,
    device_token_hash: null, device_name: 'old', is_shared_device: false, expires_at: future(), revoked: false }]);
  // a client can only send a fingerprint-shaped string; it must not match anything
  assert.equal(await checkTrustedDevice('u1', 'employee', fp, db.query), null);
  assert.equal(db.calls.length, 0, 'malformed token must not even reach the DB');
  const d = await shouldRequireMFA('u1', 'employee', fp, {}, db.query);
  assert.equal(d.requireMFA, true);
});

test('shouldRequireMFA: skip only with valid cookie token; shared device still requires MFA', async () => {
  const db = makeFakeDb();
  const { deviceToken } = await registerTrustedDevice('u1', 'client', 'f'.repeat(64), 'Safari', {}, false, 30, [], db.query);
  assert.equal((await shouldRequireMFA('u1', 'client', deviceToken, {}, db.query)).requireMFA, false);
  assert.equal((await shouldRequireMFA('u1', 'client', null, {}, db.query)).requireMFA, true);
  db.rows[0].is_shared_device = true;
  assert.equal((await shouldRequireMFA('u1', 'client', deviceToken, {}, db.query)).requireMFA, true);
});

test('revoke all revokes every device of that user+type only; tokens stop working', async () => {
  const db = makeFakeDb();
  const a = await registerTrustedDevice('u1', 'employee', '1'.repeat(64), 'A', {}, false, 30, [], db.query);
  const b = await registerTrustedDevice('u1', 'employee', '2'.repeat(64), 'B', {}, false, 30, [], db.query);
  const c = await registerTrustedDevice('u1', 'client', '3'.repeat(64), 'C', {}, false, 30, [], db.query);
  assert.equal(await revokeAllTrustedDevices('u1', 'employee', db.query), 2);
  assert.equal(await checkTrustedDevice('u1', 'employee', a.deviceToken, db.query), null);
  assert.equal(await checkTrustedDevice('u1', 'employee', b.deviceToken, db.query), null);
  assert.ok(await checkTrustedDevice('u1', 'client', c.deviceToken, db.query));
});

test('re-registering with the held cookie refreshes the same row (no duplicate) and keeps its token', async () => {
  const db = makeFakeDb();
  const first = await registerTrustedDevice('u1', 'employee', '1'.repeat(64), 'Chrome 148', {}, false, 30, [], db.query);
  // browser updated: new fingerprint, but it still presents its cookie
  const second = await registerTrustedDevice('u1', 'employee', '2'.repeat(64), 'Chrome 149', {}, false, 30, [first.deviceToken], db.query);
  assert.equal(db.rows.length, 1);
  assert.equal(second.deviceToken, first.deviceToken);
  assert.equal(db.rows[0].device_name, 'Chrome 149');
  assert.ok(await checkTrustedDevice('u1', 'employee', [second.deviceToken], db.query));
  // someone else's token cannot hijack another user's row: a new row and token are minted
  const other = await registerTrustedDevice('u2', 'employee', '3'.repeat(64), 'X', {}, false, 30, [second.deviceToken], db.query);
  assert.equal(db.rows.length, 2);
  assert.notEqual(other.deviceToken, second.deviceToken);
  // a revoked row's token is not refreshed
  db.rows[0].revoked = true;
  const redo = await registerTrustedDevice('u1', 'employee', '4'.repeat(64), 'Chrome', {}, false, 30, [first.deviceToken], db.query);
  assert.notEqual(redo.deviceToken, first.deviceToken);
});

test('no raw token ever reaches console.log / console.error', async () => {
  const logs = [];
  const origLog = console.log; const origErr = console.error;
  console.log = (...a) => logs.push(a.join(' ')); console.error = (...a) => logs.push(a.join(' '));
  try {
    const db = makeFakeDb();
    const { deviceToken } = await registerTrustedDevice('u1', 'employee', 'f'.repeat(64), 'Chrome', {}, false, 30, [], db.query);
    await checkTrustedDevice('u1', 'employee', deviceToken, db.query);
    await checkTrustedDevice('u1', 'employee', generateDeviceToken(), db.query);
    await shouldRequireMFA('u1', 'employee', deviceToken, {}, db.query);
    assert.ok(logs.length > 0);
    for (const l of logs) { assert.ok(!l.includes(deviceToken)); assert.ok(!l.includes(sha(deviceToken))); }
  } finally { console.log = origLog; console.error = origErr; }
});

test('login routes verify trust via the cookie token, never the client-sent fingerprint', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const read = (rel) => fs.readFileSync(path.resolve(dir, rel), 'utf8');
  const callRe = /await checkTrustedDevice\((.*)\);?\s*$/gm;
  for (const rel of ['../routes/auth/session.js', '../routes/auth/magicLink.js', '../routes/trustedDevices.js', '../server.js']) {
    const src = read(rel);
    const calls = [...src.matchAll(callRe)].map(m => m[1]);
    assert.ok(calls.length > 0, `${rel}: expected checkTrustedDevice calls`);
    for (const args of calls) {
      assert.ok(/getDeviceTokenFromRequest\(req\)/.test(args), `${rel}: ${args}`);
      assert.ok(!/deviceFingerprint/.test(args), `${rel}: ${args}`);
    }
  }
});

test('findUserByEmailForTrust: employees first, then clients, by table (not email domain)', async () => {
  const tables = { employees: { 'owner@gmail.com': 'e1' }, users: { 'owner@gmail.com': 'dup', 'c@romerotechsolutions.com': 'c1' } };
  const q = async (sql, params) => {
    const t = sql.includes('FROM employees') ? 'employees' : 'users';
    const id = tables[t][params[0]];
    return { rows: id ? [{ id }] : [] };
  };
  assert.deepEqual(await findUserByEmailForTrust('owner@gmail.com', q), { userId: 'e1', userType: 'employee' });
  assert.deepEqual(await findUserByEmailForTrust(' c@romerotechsolutions.com ', q), { userId: 'c1', userType: 'client' });
  assert.equal(await findUserByEmailForTrust('nobody@x.com', q), null);
  assert.equal(await findUserByEmailForTrust(['a'], q), null);
});

test('revokeTrustedDevicesOnCredentialChange revokes all for that user+type and never throws', async () => {
  const db = makeFakeDb();
  const a = await registerTrustedDevice('u1', 'employee', '1'.repeat(64), 'A', {}, false, 30, [], db.query);
  const c = await registerTrustedDevice('u1', 'client', '2'.repeat(64), 'C', {}, false, 30, [], db.query);
  assert.equal(await revokeTrustedDevicesOnCredentialChange('u1', 'employee', 'password change', db.query), 1);
  assert.equal(await checkTrustedDevice('u1', 'employee', [a.deviceToken], db.query), null);
  assert.ok(await checkTrustedDevice('u1', 'client', [c.deviceToken], db.query));
  const origErr = console.error; console.error = () => {};
  try {
    const boom = async () => { throw new Error('db down'); };
    assert.equal(await revokeTrustedDevicesOnCredentialChange('u1', 'employee', 'password reset', boom), 0);
  } finally { console.error = origErr; }
});

test('every credential-change path revokes trusted devices after the change (source guard)', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const read = (rel) => fs.readFileSync(path.resolve(dir, rel), 'utf8');
  const call = (src, reason) => {
    const i = src.indexOf(`'${reason}'`);
    assert.ok(i > 0, `missing revoke for ${reason}`);
    return i;
  };
  const pw = read('../routes/auth/password.js');
  assert.ok(call(pw, 'password reset') > pw.indexOf('SET password_hash'));
  assert.ok(call(pw, 'first password set') > pw.indexOf("UPDATE users SET password_hash"));
  const chg = call(pw, 'password change');
  assert.ok(chg > pw.indexOf('SET password_hash', pw.indexOf('/change-password')));
  const prof = read('../routes/client/profile.js');
  assert.ok(call(prof, 'password change') > prof.indexOf('password_hash = $1'));
  const mfa = read('../routes/client/mfa.js');
  assert.ok(call(mfa, 'MFA enrollment') > mfa.indexOf('mfa_enabled = true'));
  assert.ok(call(mfa, 'MFA disable') > mfa.indexOf('mfa_enabled = false'));
  // revocation is awaited
  for (const src of [pw, prof, mfa]) {
    for (const m of src.matchAll(/revokeTrustedDevicesOnCredentialChange\(/g)) {
      const before = src.slice(Math.max(0, m.index - 8), m.index);
      if (src.slice(m.index - 40, m.index).includes('import {')) continue;
      assert.ok(/await $/.test(before) || src.slice(m.index - 20, m.index).includes('import'), 'must be awaited');
    }
  }
});

test('no email-domain staff/client heuristic remains for trusted devices', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of ['../routes/trustedDevices.js', '../server.js', '../routes/auth/session.js', '../routes/auth/magicLink.js']) {
    assert.ok(!fs.readFileSync(path.resolve(dir, rel), 'utf8').includes("includes('@romerotechsolutions"), rel);
  }
});
