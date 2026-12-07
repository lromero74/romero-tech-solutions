import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { INDIVIDUAL_CONTACT_JOIN } from './agents/devices.js';

// Runs the real join fragment against the scratch DB inside BEGIN/ROLLBACK.
const cfg = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 5499),
  user: process.env.TEST_DB_USER || 'rtsdev',
  database: process.env.TEST_DB_NAME || 'rtsdev',
  password: process.env.TEST_DB_PASSWORD
};

test('individual business names resolve via lateral join (needs scratch DB)', async (t) => {
  const client = new pg.Client(cfg);
  try { await client.connect(); } catch { t.skip('scratch DB unavailable'); return; }
  try {
    await client.query('BEGIN');
    const mk = async (name, ind) => (await client.query(
      'INSERT INTO businesses (business_name, is_individual, rate_category_id) VALUES ($1,$2,NULL) RETURNING id', [name, ind])).rows[0].id;
    const user = (biz, fn, primary, ts) => client.query(
      `INSERT INTO users (email, first_name, last_name, business_id, is_primary_contact, created_at)
       VALUES ($1,$2,'L',$3,$4,$5)`, [`${fn}-${biz}@t.invalid`, fn, biz, primary, ts]);
    const solo = await mk('Individual: solo@t.invalid', true);
    await user(solo, 'Solo', false, '2024-01-01');
    const both = await mk('Individual: both@t.invalid', true);
    await user(both, 'Early', false, '2023-01-01');
    await user(both, 'Primary', true, '2024-01-01');
    const corp = await mk('Corp', false);
    await user(corp, 'Corp', true, '2024-01-01');

    const { rows } = await client.query(
      `SELECT b.id, u.first_name FROM businesses b ${INDIVIDUAL_CONTACT_JOIN} WHERE b.id = ANY($1)`,
      [[solo, both, corp]]);
    const by = Object.fromEntries(rows.map(r => [r.id, r.first_name]));
    assert.equal(rows.length, 3);
    assert.equal(by[solo], 'Solo');
    assert.equal(by[both], 'Primary');
    assert.equal(by[corp], null);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
});

test('device list query uses the shared join', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('./agents/devices.js', import.meta.url), 'utf8');
  assert.match(src, /\$\{INDIVIDUAL_CONTACT_JOIN\}/);
  assert.doesNotMatch(src, /u\.is_primary_contact = true/);
});
