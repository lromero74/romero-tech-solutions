import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { buildClientQuery, buildEmployeeQuery } from './userQueryService.js';
import { mapUsersArray } from '../utils/userMappers.js';

// Runs the real client-list query (UNION with the employee query, as the route does) against the
// scratch DB inside BEGIN/ROLLBACK.
const cfg = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 5499),
  user: process.env.TEST_DB_USER || 'rtsdev',
  database: process.env.TEST_DB_NAME || 'rtsdev',
  password: process.env.TEST_DB_PASSWORD
};

test('client list rows carry business id, is_individual and the person name (needs scratch DB)', async (t) => {
  const client = new pg.Client(cfg);
  try { await client.connect(); } catch { t.skip('scratch DB unavailable'); return; }
  try {
    await client.query('BEGIN');
    const mk = async (name, ind) => (await client.query(
      'INSERT INTO businesses (business_name, is_individual, rate_category_id) VALUES ($1,$2,NULL) RETURNING id', [name, ind])).rows[0].id;
    const solo = await mk('Individual: zz-solo@t.invalid', true);
    const corp = await mk('ZZ Corp', false);
    const ins = (biz, email, fn) => client.query(
      `INSERT INTO users (email, first_name, last_name, business_id) VALUES ($1,$2,'Last',$3)`, [email, fn, biz]);
    await ins(solo, 'zz-solo@t.invalid', 'Solo');
    await ins(corp, 'zz-corp@t.invalid', 'Corp');

    const sql = `SELECT * FROM ((${buildEmployeeQuery()} HAVING 'client' = ANY(array_agg(DISTINCT r.name)))
      UNION ALL (${buildClientQuery()} WHERE u.role = 'client')) combined WHERE email LIKE 'zz-%@t.invalid'`;
    const { rows } = await client.query(sql);
    const mapped = Object.fromEntries(mapUsersArray(rows).map(u => [u.email, u]));
    const s = mapped['zz-solo@t.invalid'];
    const c = mapped['zz-corp@t.invalid'];
    assert.ok(s && c, 'both seeded clients returned');
    assert.equal(s.businessId, solo);
    assert.equal(s.isIndividual, true);
    assert.equal(s.firstName, 'Solo');
    assert.equal(s.businessName, 'Individual: zz-solo@t.invalid');
    assert.equal(c.businessId, corp);
    assert.equal(c.isIndividual, false);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
});
