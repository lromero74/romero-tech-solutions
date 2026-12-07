import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

// Endpoint tests against the scratch DB inside BEGIN/ROLLBACK.
process.env.FEATURE_REMOTE_CONTROL = 'true';
const { default: router, buildRdpFileHandler } = await import('./remoteControl.js');

const cfg = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 5499),
  user: process.env.TEST_DB_USER || 'rtsdev',
  database: process.env.TEST_DB_NAME || 'rtsdev',
  password: process.env.TEST_DB_PASSWORD
};
const mkRes = () => ({
  statusCode: 200, body: null, headers: {},
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; },
  send(b) { this.body = b; return this; },
  setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
});
const quiet = async (fn) => { const o = [console.log, console.error]; console.log = console.error = () => {}; try { return await fn(); } finally { [console.log, console.error] = o; } };

test('route is mounted behind auth + manage.remote_control.enable + handler', () => {
  const layer = router.stack.find((l) => l.route?.path === '/agents/:agent_id/rdp/file' && l.route.methods.post);
  assert.ok(layer);
  assert.equal(layer.route.stack.length, 3);
});

test('permission middleware denies without manage.remote_control.enable', async () => {
  const { permissionService } = await import('../services/permissionService.js');
  const { requirePermission } = await import('../middleware/permissionMiddleware.js');
  const orig = { c: permissionService.checkPermission, r: permissionService.getUserRoles, l: permissionService.logPermissionAttempt };
  permissionService.checkPermission = async () => false;
  permissionService.getUserRoles = async () => [];
  permissionService.logPermissionAttempt = async () => {};
  try {
    const res = mkRes(); let nexted = false;
    await quiet(() => requirePermission('manage.remote_control.enable')({ session: { userId: 'e1' }, params: {}, headers: {}, ip: '1.1.1.1', method: 'POST', originalUrl: '/x' }, res, () => { nexted = true; }));
    assert.equal(res.statusCode, 403);
    assert.equal(nexted, false);
  } finally { permissionService.checkPermission = orig.c; permissionService.getUserRoles = orig.r; permissionService.logPermissionAttempt = orig.l; }
});

test('handler: 400 bad id, 404, 409 not ready, 200 file + audit (scratch DB)', async (t) => {
  const client = new pg.Client(cfg);
  try { await client.connect(); } catch { t.skip('scratch DB unavailable'); return; }
  try {
    await client.query('BEGIN');
    const run = (q, p) => client.query(q, p);
    const handler = buildRdpFileHandler({ run });
    const call = async (id) => { const res = mkRes(); await quiet(() => handler({ params: { agent_id: id }, user: { id: userId }, headers: {}, socket: { remoteAddress: '203.0.113.9' } }, res)); return res; };

    const emp = await client.query(`SELECT id FROM employees LIMIT 1`);
    let userId = emp.rows[0]?.id;
    if (!userId) {
      userId = (await client.query(`INSERT INTO employees (email, first_name, last_name) VALUES ('rdp-t@t.invalid','R','T') RETURNING id`)).rows[0].id;
    }
    const mk = async (name, vals) => (await client.query(
      `INSERT INTO agent_devices (agent_token, device_name, device_type, os_type, agent_version, rdp_listening, tailscale_up, tailscale_ip, tailscale_name)
       VALUES ($1,$2,'laptop','linux','1.0.0',$3,$4,$5,$6) RETURNING id`,
      [`tok-${Math.random()}`, name, ...vals])).rows[0].id;

    assert.equal((await call('not-a-uuid')).statusCode, 400);
    assert.equal((await call('11111111-1111-1111-1111-111111111111')).statusCode, 404);

    const notReady = await mk('nr', [true, false, '100.64.0.5', 'nr.ts.net']);
    const r409 = await call(notReady);
    assert.equal(r409.statusCode, 409);
    assert.equal(r409.body.code, 'RDP_NOT_READY');
    assert.equal((await client.query(`SELECT count(*)::int n FROM remote_control_sessions WHERE agent_device_id=$1`, [notReady])).rows[0].n, 0);

    const hostile = await mk('evil"\r\nSet-Cookie: x=1', [true, true, '100.64.0.7', 'box.tail1.ts.net']);
    const ok = await call(hostile);
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.headers['content-type'], 'application/x-rdp');
    assert.match(ok.headers['content-disposition'], /^attachment; filename="rts-[A-Za-z0-9._-]+\.rdp"$/);
    assert.ok(!/[\r\n]/.test(ok.headers['content-disposition']));
    assert.equal(ok.body, ['full address:s:box.tail1.ts.net:3389', 'prompt for credentials:i:1', 'authentication level:i:0',
      'screen mode id:i:2', 'redirectclipboard:i:1', 'audiomode:i:2', ''].join('\r\n'));
    assert.doesNotMatch(ok.body, /username|password/i);
    const audit = await client.query(`SELECT * FROM remote_control_sessions WHERE agent_device_id=$1`, [hostile]);
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].initiated_by_user, userId);
    assert.equal(audit.rows[0].metadata.transport, 'rdp_file');
    assert.equal(audit.rows[0].metadata.approval_required, false);
    assert.equal(audit.rows[0].metadata.status, 'completed');
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
});
