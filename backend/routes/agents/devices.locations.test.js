import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { v5 as uuidv5 } from 'uuid';

// TRIAL_NAMESPACE mirrors backend/routes/agents/trial.js (module-local there,
// so the test pins the same value with a citation instead of importing it).
const TRIAL_NAMESPACE = 'a8f5f167-d5e9-4c91-a3d2-7e5c8f9b1c4a';

let empCounter = 0;

// Regression: a device that moved businesses kept its old service_location_id,
// so the dashboard showed the wrong business's address. PATCH /:agent_id,
// token creation, and registration must all refuse a location from another
// business, and the list/detail joins must not surface one if it slips in.
const { getPool } = await import('../../config/database.js');
const { default: devicesRouter } = await import('./devices.js');
const registrationRouter = (await import('./registration.js')).default;
const trialRouter = (await import('./trial.js')).default;

// Best-effort cleanup for tests whose handler COMMITs (register + convert
// success paths use pool.query BEGIN/COMMIT, which commits withDb's outer
// transaction). Keeps the shared scratch DB clean for other files.
async function cleanupLeaked(client, { agents = [], tokens = [], locs = [], bizs = [], emps = [] }) {
  try {
    if (tokens.length) await client.query('DELETE FROM agent_registration_tokens WHERE token = ANY($1)', [tokens]);
    if (agents.length) await client.query('DELETE FROM agent_devices WHERE id = ANY($1::uuid[])', [agents]);
    if (locs.length) await client.query('DELETE FROM service_locations WHERE id = ANY($1::uuid[])', [locs]);
    if (bizs.length) await client.query('DELETE FROM businesses WHERE id = ANY($1::uuid[])', [bizs]);
    if (emps.length) await client.query('DELETE FROM employees WHERE id = ANY($1::uuid[])', [emps]);
  } catch { /* cleanup is best-effort */ }
}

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
    // Unique per test: success-path handlers COMMIT, so a fixed email
    // would collide with leaked rows from an earlier test.
    const emp = (await client.query(`INSERT INTO employees (email) VALUES ($1) RETURNING id`, [`loc-test-${++empCounter}@t.invalid`])).rows[0].id;
    const bizA = (await client.query(`INSERT INTO businesses (business_name, is_individual) VALUES ('Biz A', false) RETURNING id`)).rows[0].id;
    const bizB = (await client.query(`INSERT INTO businesses (business_name, is_individual) VALUES ('Biz B', false) RETURNING id`)).rows[0].id;
    const locA = (await client.query(
      `INSERT INTO service_locations (business_id, location_name, city, state, zip_code) VALUES ($1, 'A HQ', 'Escondido', 'CA', '92026') RETURNING id`,
      [bizA])).rows[0].id;
    const locB = (await client.query(
      `INSERT INTO service_locations (business_id, location_name, city, state, zip_code) VALUES ($1, 'B HQ', 'Escondido', 'CA', '92026') RETURNING id`,
      [bizB])).rows[0].id;
    const dev = (await client.query(
      `INSERT INTO agent_devices (agent_token, device_name, device_type, os_type, agent_version, business_id)
       VALUES ('tok-loc','loc-host','laptop','linux','1.0.0',$1) RETURNING id`,
      [bizA])).rows[0].id;
    await fn({ client, emp, bizA, bizB, locA, locB, dev });
  } finally {
    pool.query = origQuery;
    pool.connect = origConnect;
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
    await pool.end().catch(() => {});
  }
}

test('PATCH agent: same-business location accepted, cross-business rejected', async (t) => {
  await withDb(t, async ({ client, dev, locA, locB }) => {
    const patch = last(devicesRouter, '/:agent_id', 'patch');
    const run = async (body) => {
      const res = mkRes();
      await quiet(() => patch({ params: { agent_id: dev }, body, user: { id: 'x', role: 'admin' } }, res));
      return res;
    };

    let res = await run({ service_location_id: locA });
    assert.equal(res.statusCode, 200);
    assert.equal((await client.query('SELECT service_location_id FROM agent_devices WHERE id=$1', [dev])).rows[0].service_location_id, locA);

    res = await run({ service_location_id: locB });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'LOCATION_BUSINESS_MISMATCH');
    assert.equal((await client.query('SELECT service_location_id FROM agent_devices WHERE id=$1', [dev])).rows[0].service_location_id, locA);

    res = await run({ service_location_id: 'not-a-uuid' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'INVALID_SERVICE_LOCATION');

    res = await run({ service_location_id: '00000000-0000-4000-8000-000000000000' });
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, 'LOCATION_NOT_FOUND');

    res = await run({ service_location_id: null });
    assert.equal(res.statusCode, 200);
    assert.equal((await client.query('SELECT service_location_id FROM agent_devices WHERE id=$1', [dev])).rows[0].service_location_id, null);
  });
});

test('registration token creation rejects cross-business location', async (t) => {
  await withDb(t, async ({ emp, bizA, locB }) => {
    const post = last(devicesRouter, '/registration-tokens', 'post');
    const res = mkRes();
    await quiet(() => post(
      { body: { business_id: bizA, service_location_id: locB }, user: { id: emp, role: 'admin' } },
      res
    ));
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'LOCATION_BUSINESS_MISMATCH');
  });
});

test('registration refuses a token whose location is from another business', async (t) => {
  await withDb(t, async ({ client, emp, bizA, locB }) => {
    const register = registrationRouter.stack
      .filter((x) => x.route)
      .map((x) => x.route)
      .find((r) => r.path === '/register' && r.methods.post);
    assert.ok(register, 'registration route exists');
    const handle = register.stack[register.stack.length - 1].handle;
    await client.query(
      `INSERT INTO agent_registration_tokens (id, token, business_id, service_location_id, created_by, expires_at)
       VALUES (gen_random_uuid(), 'tok-mismatch', $1, $2, $3, NOW() + interval '1 hour')`,
      [bizA, locB, emp]
    );
    const res = mkRes();
    await quiet(() => handle(
      { body: { registration_token: 'tok-mismatch', device_name: 'd', device_type: 'laptop', os_type: 'linux' } },
      res
    ));
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'LOCATION_BUSINESS_MISMATCH');
  });
});

test('detail hides a service location from another business', async (t) => {
  await withDb(t, async ({ client, dev, locB }) => {
    // Simulate the legacy bad state directly: location belongs elsewhere.
    // (On a DB with migration 119 applied the trigger rejects this write;
    // the scratch schema predates it, which is what lets us test the mask.)
    await client.query('UPDATE agent_devices SET service_location_id=$2 WHERE id=$1', [dev, locB]);
    const detail = last(devicesRouter, '/:agent_id', 'get');
    const res = mkRes();
    await quiet(() => detail({ params: { agent_id: dev }, user: { id: 'x', role: 'admin' } }, res));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.location_name, null);
  });
});

test('trial convert rejects a token whose location is from another business', async (t) => {
  await withDb(t, async ({ client, emp, bizA, locB }) => {
    const convert = last(trialRouter, '/trial/convert', 'post');
    const trialUUID = uuidv5('trial-conv-loc', TRIAL_NAMESPACE);
    await client.query(
      `INSERT INTO agent_devices (id, agent_token, device_name, device_type, os_type, agent_version, is_trial, trial_end_date)
       VALUES ($1, 'tok-trial', 'Trial laptop', 'laptop', 'linux', '1.0.0', true, NOW() + interval '30 days')`,
      [trialUUID]
    );
    await client.query(
      `INSERT INTO agent_registration_tokens (id, token, business_id, service_location_id, created_by, expires_at)
       VALUES (gen_random_uuid(), 'tok-conv-loc', $1, $2, $3, NOW() + interval '1 hour')`,
      [bizA, locB, emp]
    );
    const res = mkRes();
    await quiet(() => convert(
      { body: { trial_id: 'trial-conv-loc', registration_token: 'tok-conv-loc', preserve_data: false } },
      res
    ));
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'LOCATION_BUSINESS_MISMATCH');
    // Nothing converted: no paid agent spawned from the trial row.
    const n = (await client.query(
      `SELECT count(*)::int AS n FROM agent_devices WHERE trial_original_id = $1`, [trialUUID])).rows[0].n;
    assert.equal(n, 0);
  });
});

test('trial convert succeeds when token location matches the business', async (t) => {
  await withDb(t, async ({ client, emp, bizA, bizB, locA, locB, dev }) => {
    const trialUUID = uuidv5('trial-conv-ok', TRIAL_NAMESPACE);
    await client.query(
      `INSERT INTO agent_devices (id, agent_token, device_name, device_type, os_type, agent_version, is_trial, trial_end_date)
       VALUES ($1, 'tok-trial-ok', 'Trial laptop', 'laptop', 'linux', '1.0.0', true, NOW() + interval '30 days')`,
      [trialUUID]
    );
    await client.query(
      `INSERT INTO agent_registration_tokens (id, token, business_id, service_location_id, created_by, expires_at)
       VALUES (gen_random_uuid(), 'tok-conv-ok', $1, $2, $3, NOW() + interval '1 hour')`,
      [bizA, locA, emp]
    );
    try {
      const convert = last(trialRouter, '/trial/convert', 'post');
      const res = mkRes();
      await quiet(() => convert(
        { body: { trial_id: 'trial-conv-ok', registration_token: 'tok-conv-ok', preserve_data: false } },
        res
      ));
      assert.equal(res.statusCode, 200);
      const newId = res.body.data.agent_id;
      const row = (await client.query(
        'SELECT business_id, service_location_id FROM agent_devices WHERE id = $1', [newId])).rows[0];
      assert.equal(row.business_id, bizA);
      assert.equal(row.service_location_id, locA);
    } finally {
      // The handler COMMITs, so clean up explicitly for the shared scratch DB.
      const newRows = await client.query(
        `SELECT id FROM agent_devices WHERE trial_original_id = $1`, [trialUUID]).catch(() => ({ rows: [] }));
      await cleanupLeaked(client, {
        agents: [dev, trialUUID, ...newRows.rows.map((r) => r.id)],
        tokens: ['tok-conv-ok'],
        locs: [locA, locB],
        bizs: [bizA, bizB],
        emps: [emp],
      });
    }
  });
});

test('trial heartbeat clears the location when the business changes', async (t) => {
  await withDb(t, async ({ client, bizA, locA }) => {
    const trialUUID = uuidv5('trial-hb-loc', TRIAL_NAMESPACE);
    await client.query(
      `INSERT INTO agent_devices (id, agent_token, device_name, device_type, os_type, agent_version,
                                  is_trial, trial_end_date, business_id, service_location_id)
       VALUES ($1, 'tok-hb', 'HB laptop', 'laptop', 'linux', '1.0.0', true, NOW() + interval '30 days', $2, $3)`,
      [trialUUID, bizA, locA]
    );
    const beat = last(trialRouter, '/trial/heartbeat', 'post');
    const res = mkRes();
    // Fresh email mints a new Free-tier business, unlike the device's own.
    await quiet(() => beat(
      { body: { trial_id: 'trial-hb-loc', device_name: 'HB laptop', os_type: 'linux', trial_email: `hb-loc-${empCounter}@t.invalid` } },
      res
    ));
    assert.equal(res.statusCode, 200);
    const row = (await client.query(
      'SELECT business_id, service_location_id FROM agent_devices WHERE id = $1', [trialUUID])).rows[0];
    assert.notEqual(row.business_id, bizA);
    assert.equal(row.service_location_id, null);
  });
});

test('register stays atomic: device and token consumed together', async (t) => {
  await withDb(t, async ({ client, emp, bizA, bizB, locA, locB, dev }) => {
    await client.query(
      `INSERT INTO agent_registration_tokens (id, token, business_id, service_location_id, created_by, expires_at)
       VALUES (gen_random_uuid(), 'tok-reg-ok', $1, $2, $3, NOW() + interval '1 hour')`,
      [bizA, locA, emp]
    );
    try {
      const register = last(registrationRouter, '/register', 'post');
      const res = mkRes();
      await quiet(() => register(
        { body: { registration_token: 'tok-reg-ok', device_name: 'Reg laptop', device_type: 'laptop', os_type: 'linux' } },
        res
      ));
      assert.equal(res.statusCode, 200);
      const newId = res.body.data.agent_id;
      const row = (await client.query(
        'SELECT business_id, service_location_id FROM agent_devices WHERE id = $1', [newId])).rows[0];
      assert.equal(row.business_id, bizA);
      assert.equal(row.service_location_id, locA);
      const tok = (await client.query(
        'SELECT is_used FROM agent_registration_tokens WHERE token = $1', ['tok-reg-ok'])).rows[0];
      assert.equal(tok.is_used, true);
    } finally {
      const newRows = await client.query(
        `SELECT id FROM agent_devices WHERE device_name = 'Reg laptop'`).catch(() => ({ rows: [] }));
      await cleanupLeaked(client, {
        agents: [dev, ...newRows.rows.map((r) => r.id)],
        tokens: ['tok-reg-ok'],
        locs: [locA, locB],
        bizs: [bizA, bizB],
        emps: [emp],
      });
    }
  });
});
