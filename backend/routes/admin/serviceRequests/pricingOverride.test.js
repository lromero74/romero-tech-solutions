import { test } from 'node:test';
import assert from 'node:assert/strict';
import router, { makePricingOverrideHandler, PRICING_OVERRIDE_PERMISSION } from './pricingOverride.js';
import { buildTimeBreakdownData } from './queries.js';

const ID = '3f2b8c1e-5a4d-4e7a-9b1c-0d2e3f4a5b61';
const user = { id: 'e1', firstName: 'Boss', lastName: 'Man', email: 'b@x' };

function mkRes() {
  const r = { status(s) { r.code = s; return r; }, json(b) { r.body = b; return r; } };
  return r;
}

// Fake pool: scripted by SQL regex; records every statement.
function mkPool({ exists = true, invoice = false, stored = null, failOn } = {}) {
  const log = [];
  const run = async (sql, params) => {
    log.push({ sql, params });
    if (failOn && failOn.test(sql)) throw new Error('boom');
    if (/FOR UPDATE/.test(sql)) return { rows: exists ? [{ pricing_override: stored }] : [] };
    if (/FROM invoices/.test(sql)) return { rows: invoice ? [{ '?column?': 1 }] : [] };
    if (/hourly_rate_categories|FROM businesses/.test(sql)) return { rows: [{ base_hourly_rate: '150', category_name: 'S' }] };
    if (/FROM service_requests WHERE id/.test(sql)) return { rows: [{ business_id: 'b', client_id: 'c', pricing_override: log.override ?? stored }] };
    if (/COUNT\(\*\)/.test(sql)) return { rows: [{ count: '1' }] };
    if (/system_settings/.test(sql)) return { rows: [] };
    if (/service_hour_rate_tiers/.test(sql)) return { rows: [] };
    if (/time_entries/.test(sql)) {
      const s = new Date('2026-03-03T18:00:00Z');
      return { rows: [{ start_time: s, end_time: new Date(s.getTime() + 90 * 60000) }] };
    }
    if (/UPDATE service_requests/.test(sql)) { log.override = params[1] ? JSON.parse(params[1]) : null; return { rows: [] }; }
    return { rows: [] };
  };
  return { log, query: run, connect: async () => ({ query: run, release() { log.released = (log.released || 0) + 1; } }) };
}
const call = async (pool, req) => {
  const res = mkRes();
  await makePricingOverrideHandler(async () => pool)({ params: { id: ID }, user, ...req }, res);
  return res;
};
const BODY = { firstHourPrice: 0, laterHourRate: 150, reason: 'site said first hour free' };

test('route is guarded by override.service_request_pricing.enable (unauthenticated -> 401)', async () => {
  const layer = router.stack.find(l => l.route && l.route.path === '/service-requests/:id/pricing-override' && l.route.methods.put);
  assert.ok(layer);
  assert.equal(PRICING_OVERRIDE_PERMISSION, 'override.service_request_pricing.enable');
  assert.equal(layer.route.stack.length, 2);
  const res = mkRes();
  await layer.route.stack[0].handle({ headers: {}, session: null }, res, () => assert.fail('must not pass'));
  assert.equal(res.code, 401);
});

test('sets override, appends history, returns recomputed breakdown', async () => {
  const pool = mkPool();
  const res = await call(pool, { body: BODY });
  assert.equal(res.code, undefined);
  assert.equal(res.body.success, true);
  const upd = pool.log.find(l => /UPDATE service_requests/.test(l.sql));
  assert.ok(upd.sql.includes('$2::jsonb') && upd.sql.includes('||'), 'parameterized, append-only');
  const next = JSON.parse(upd.params[1]);
  assert.equal(next.firstHourPrice, 0);
  assert.equal(next.laterHourRate, 150);
  assert.equal(next.setByEmployeeId, 'e1');
  assert.equal(next.setByName, 'Boss Man');
  const [entry] = JSON.parse(upd.params[2]);
  assert.equal(entry.action, 'set');
  assert.equal(entry.old, null);
  assert.equal(entry.reason, BODY.reason);
  assert.ok(pool.log.some(l => l.sql === 'COMMIT'));
  assert.equal(res.body.data.totalCost, 75); // 90 min: free hour + 30 min @150
  assert.equal(res.body.data.pricingOverride.reason, BODY.reason);
  assert.equal(res.body.data.standardRate, 150);
  assert.equal(pool.log.released, 1);
});

test('clear records old value; clearing nothing is a no-op', async () => {
  const stored = { firstHourPrice: 0, laterHourRate: 150, reason: 'r' };
  const pool = mkPool({ stored });
  const res = await call(pool, { body: { clear: true } });
  assert.equal(res.body.success, true);
  const upd = pool.log.find(l => /UPDATE service_requests/.test(l.sql));
  assert.equal(upd.params[1], null);
  const [entry] = JSON.parse(upd.params[2]);
  assert.equal(entry.action, 'clear');
  assert.equal(entry.old.laterHourRate, 150);
  assert.equal(entry.new, null);

  const none = mkPool();
  const r2 = await call(none, { body: { clear: true } });
  assert.equal(r2.body.success, true);
  assert.ok(!none.log.some(l => /UPDATE service_requests/.test(l.sql)));
});

test('409 when an invoice exists; 404 missing/soft-deleted; nothing written', async () => {
  const p1 = mkPool({ invoice: true });
  const r1 = await call(p1, { body: BODY });
  assert.equal(r1.code, 409);
  assert.ok(!p1.log.some(l => /UPDATE service_requests/.test(l.sql)));
  assert.ok(p1.log.some(l => l.sql === 'ROLLBACK'));
  const p2 = mkPool({ exists: false });
  assert.equal((await call(p2, { body: BODY })).code, 404);
  assert.ok(/soft_delete = false/.test(p2.log.find(l => /FOR UPDATE/.test(l.sql)).sql));
});

test('invalid id / body -> 400 before touching the database', async () => {
  const pool = mkPool();
  const bad = [{ ...BODY, reason: 'x' }, { ...BODY, firstHourPrice: -1 }, { ...BODY, laterHourRate: 20000 }, { reason: 'abcd' }, { ...BODY, extra: 1 }];
  for (const body of bad) assert.equal((await call(pool, { body })).code, 400, JSON.stringify(body));
  const res = mkRes();
  await makePricingOverrideHandler(async () => pool)({ params: { id: "1'; DROP TABLE x;--" }, body: BODY, user }, res);
  assert.equal(res.code, 400);
  assert.equal(pool.log.length, 0);
});

test('DB failure -> 500 generic message, rollback, connection released', async () => {
  const pool = mkPool({ failOn: /UPDATE service_requests/ });
  const res = await call(pool, { body: BODY });
  assert.equal(res.code, 500);
  assert.ok(!JSON.stringify(res.body).includes('boom'));
  assert.ok(pool.log.some(l => l.sql === 'ROLLBACK'));
  assert.equal(pool.log.released, 1);
});

test('buildTimeBreakdownData exposes the stored override (no entries case too)', () => {
  const d = buildTimeBreakdownData({ rate: { baseRate: 150 }, isFirst: false, entries: [], result: {}, override: { reason: 'r' } });
  assert.equal(d.pricingOverride.reason, 'r');
  assert.equal(d.totalMinutes, 0);
});
