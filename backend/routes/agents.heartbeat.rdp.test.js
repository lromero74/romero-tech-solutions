import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

// Runs the real heartbeat handler; the shared pool's query is redirected to a
// scratch-DB client inside BEGIN/ROLLBACK so nothing persists.
const { getPool } = await import('../config/database.js');
const { default: router } = await import('./agents/registration.js');
const { websocketService: ws } = await import('../services/websocketService.js');

const cfg = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 5499),
  user: process.env.TEST_DB_USER || 'rtsdev',
  database: process.env.TEST_DB_NAME || 'rtsdev',
  password: process.env.TEST_DB_PASSWORD
};
const layer = router.stack.find((l) => l.route?.path === '/:agent_id/heartbeat' && l.route.methods.post);
const handler = layer.route.stack[layer.route.stack.length - 1].handle;
const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const quiet = async (fn) => { const o = [console.log, console.error, console.warn]; console.log = console.error = console.warn = () => {}; try { return await fn(); } finally { [console.log, console.error, console.warn] = o; } };

test('heartbeat stores validated RDP fields, COALESCEs, broadcasts derived rdpReady', async (t) => {
  const client = new pg.Client(cfg);
  try { await client.connect(); } catch { t.skip('scratch DB unavailable'); return; }
  const pool = await getPool();
  const origQuery = pool.query;
  const origBroadcast = ws.broadcastAgentStatusUpdate;
  const broadcasts = [];
  try {
    await client.query('BEGIN');
    pool.query = (text, params) => client.query(text, params);
    ws.broadcastAgentStatusUpdate = (p) => { broadcasts.push(p); };
    const id = (await client.query(
      `INSERT INTO agent_devices (agent_token, device_name, device_type, os_type, agent_version)
       VALUES ('tok-rdp-hb','hb','laptop','linux','1.0.0') RETURNING id`)).rows[0].id;
    const beat = async (body) => { const res = mkRes(); await quiet(() => handler({ params: { agent_id: id }, body }, res)); return res; };
    const row = async () => (await client.query(`SELECT rdp_listening, tailscale_up, tailscale_ip, tailscale_name FROM agent_devices WHERE id=$1`, [id])).rows[0];

    // 1. Older agent: nothing sent -> stays null, not ready.
    await beat({ status: 'online' });
    assert.deepEqual(await row(), { rdp_listening: null, tailscale_up: null, tailscale_ip: null, tailscale_name: null });
    assert.equal(broadcasts.at(-1).rdpReady, false);

    // 2. Hostile values are ignored (null), not stored.
    await beat({ rdp_listening: 'true', tailscale_up: 1, tailscale_ip: '100.64.0.1\r\nusername:s:x', tailscale_name: 'a b\n' });
    assert.deepEqual(await row(), { rdp_listening: null, tailscale_up: null, tailscale_ip: null, tailscale_name: null });

    // 3. Valid values stored; broadcast derives readiness.
    await beat({ rdp_listening: true, tailscale_up: true, tailscale_ip: '100.64.0.9', tailscale_name: 'box.ts.net' });
    assert.deepEqual(await row(), { rdp_listening: true, tailscale_up: true, tailscale_ip: '100.64.0.9', tailscale_name: 'box.ts.net' });
    assert.equal(broadcasts.at(-1).rdpReady, true);
    assert.equal(broadcasts.at(-1).rdpHost, 'box.ts.net');

    // 4. COALESCE: a later heartbeat without the fields keeps them.
    await beat({ status: 'online' });
    assert.equal((await row()).tailscale_ip, '100.64.0.9');
    assert.equal(broadcasts.at(-1).rdpReady, true);

    // 5. Explicit false flips readiness.
    await beat({ rdp_listening: false });
    assert.equal((await row()).rdp_listening, false);
    assert.equal(broadcasts.at(-1).rdpReady, false);
  } finally {
    pool.query = origQuery;
    ws.broadcastAgentStatusUpdate = origBroadcast;
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
    await pool.end().catch(() => {});
  }
});
