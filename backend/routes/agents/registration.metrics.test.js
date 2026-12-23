import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

// Guards the metrics INSERT column list (84 placeholders): a drift between
// the column list and the values array 500s every metrics post. Posts a
// stuck-flagged payload and its clear, then reads both rows back.
const { getPool } = await import('../../config/database.js');
const registrationRouter = (await import('./registration.js')).default;

const cfg = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 5499),
  user: process.env.TEST_DB_USER || 'rtsdev',
  database: process.env.TEST_DB_NAME || 'rtsdev',
  password: process.env.TEST_DB_PASSWORD
};
const last = (router, path, method) => {
  const l = router.stack.find((x) => x.route?.path === path && x.route.methods[method]);
  return l.route.stack[l.route.stack.length - 1].handle;
};
const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const quiet = async (fn) => { const o = [console.log, console.error, console.warn]; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { [console.log, console.error, console.warn] = o; } };

async function withDb(t, fn) {
  const client = new pg.Client(cfg);
  try { await client.connect(); } catch { t.skip('scratch DB unavailable'); return; }
  const pool = await getPool();
  const origQuery = pool.query;
  const origConnect = pool.connect;
  try {
    await client.query('BEGIN');
    pool.query = (text, params) => client.query(text, params);
    pool.connect = async () => ({
      query: (text, params) => (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i.test(text) ? Promise.resolve({}) : client.query(text, params)),
      release() {}
    });
    const dev = (await client.query(
      `INSERT INTO agent_devices (agent_token, device_name, device_type, os_type, agent_version)
       VALUES ('tok-stuck','stuck-host','laptop','linux','1.0.0') RETURNING id`)).rows[0].id;
    await fn({ client, dev });
  } finally {
    pool.query = origQuery;
    pool.connect = origConnect;
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
    await pool.end().catch(() => {});
  }
}

test('metrics ingest stores update_service_stuck true then cleared', async (t) => {
  await withDb(t, async ({ client, dev }) => {
    const post = last(registrationRouter, '/:agent_id/metrics', 'post');
    const send = async (flag) => {
      const res = mkRes();
      await quiet(() => post({
        params: { agent_id: dev },
        body: { metrics: { cpu_percent: 10, patch_scan_ok: false, update_service_stuck: flag } },
      }, res));
      return res;
    };
    let res = await send(true);
    assert.equal(res.statusCode, 200);
    let row = (await client.query(
      'SELECT patch_scan_ok, update_service_stuck FROM agent_metrics WHERE agent_device_id = $1 ORDER BY collected_at DESC LIMIT 1',
      [dev])).rows[0];
    assert.equal(row.update_service_stuck, true);
    assert.equal(row.patch_scan_ok, false);

    res = await send(false);
    assert.equal(res.statusCode, 200);
    row = (await client.query(
      'SELECT update_service_stuck FROM agent_metrics WHERE agent_device_id = $1 ORDER BY collected_at DESC LIMIT 1',
      [dev])).rows[0];
    assert.equal(row.update_service_stuck, false);
  });
});
