import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCloseHandler } from './lifecycle.js';
import { computeRequestPricing } from '../../../services/engagementPricing.js';

const ID = '3f2b8c1e-5a4d-4e7a-9b1c-0d2e3f4a5b61';
const user = { id: 'e1' };
const noTz = { initTimezone: async () => {} };

// Tier rows are Pacific wall-clock (see services/engagementPricing.test.js).
const row = (tier_name, tier_level, rate_multiplier, day_of_week, time_start, time_end) =>
  ({ tier_name, tier_level, rate_multiplier, day_of_week, time_start, time_end });
const TIERS = [];
for (let d = 0; d <= 6; d++) {
  TIERS.push(row('Emergency', 3, '2.00', d, '00:00:00', '08:00:00'));
  TIERS.push(row('Emergency', 3, '2.00', d, '22:00:00', '23:00:00'));
  TIERS.push(row('Emergency', 3, '2.00', d, '23:00:00', '00:00:00'));
}
for (let d = 1; d <= 5; d++) {
  TIERS.push(row('Standard', 1, '1.00', d, '08:00:00', '17:00:00'));
  TIERS.push(row('Premium', 2, '1.50', d, '17:00:00', '22:00:00'));
}
for (const d of [0, 6]) TIERS.push(row('Premium', 2, '1.50', d, '08:00:00', '22:00:00'));

// Saturday 2026-02-07 18:00 PST, 60 minutes, first engagement, offer $50 flat.
const START = new Date('2026-02-08T02:00:00Z');
const END = new Date(START.getTime() + 60 * 60000);
const OFFER = { enabled: true, firstHourPrice: 50, laterHoursAtBaseRate: true };

function mkPool({ reason = 'Complete', manual = false } = {}) {
  const log = [];
  const query = async (sql, params) => {
    log.push({ sql, params });
    if (/srs\.name AS status/.test(sql)) return { rows: [{ status: 'In Progress' }] };
    if (/FROM service_request_statuses\s+WHERE LOWER\(name\) = 'closed'/.test(sql)) return { rows: [{ id: 'st-closed' }] };
    if (/^\s*UPDATE service_requests/.test(sql)) return { rows: [{ id: ID, request_number: 'SR-1', closed_at: END }] };
    if (/UPDATE service_request_time_entries/.test(sql)) return { rowCount: 0, rows: [] };
    if (/INSERT INTO service_request_history/.test(sql)) return { rows: [] };
    if (/FROM service_request_closure_reasons/.test(sql)) return { rows: [{ reason_name: reason }] };
    if (/sr\.requested_duration_minutes/.test(sql)) {
      return { rows: [{ id: ID, request_number: 'SR-1', title: 't', business_id: 'b1', closed_at: END,
        requested_datetime: null, requested_duration_minutes: null, business_name: 'B', rate_category_id: 'rc' }] };
    }
    if (/FROM company_settings/.test(sql)) return { rows: [{ setting_key: 'invoice_due_days', setting_value: '30' }] };
    if (/SELECT business_id, client_id, pricing_override/.test(sql)) return { rows: [{ business_id: 'b1', client_id: 'c1', pricing_override: null }] };
    if (/hourly_rate_categories/.test(sql)) return { rows: [{ base_hourly_rate: '150', category_name: 'Standard' }] };
    if (/COUNT\(\*\) as count\s+FROM service_requests/.test(sql)) return { rows: [{ count: '0' }] };
    if (/system_settings/.test(sql)) return { rows: [{ setting_value: OFFER }] };
    if (/service_hour_rate_tiers/.test(sql)) return { rows: TIERS };
    if (/FROM service_request_time_entries/.test(sql) && /start_time/.test(sql)) return { rows: [{ start_time: START, end_time: END, is_manual: manual }] };
    if (/FROM service_request_time_entries/.test(sql)) return { rows: [{ has_time: true }] };
    if (/COUNT\(\*\) as count FROM invoices/.test(sql)) return { rows: [{ count: '0' }] };
    if (/INSERT INTO invoices/.test(sql)) return { rows: [{ id: 'inv-1', invoice_number: 'INV-X-0001' }] };
    if (/FROM businesses b\s+JOIN users u/.test(sql)) return { rows: [{ client_id: 'u1' }] };
    return { rows: [] };
  };
  return { log, query };
}

function mkWs() {
  const calls = [];
  const rec = (n) => (...a) => calls.push([n, ...a]);
  return { calls, notifyClientOfInvoiceUpdate: rec('client'), broadcastInvoiceUpdateToAdmins: rec('admins'), broadcastServiceRequestUpdate: rec('sr') };
}

async function run({ ws, reason, notify, manual } = {}) {
  const pool = mkPool({ reason, manual });
  const res = { status(s) { res.code = s; return res; }, json(b) { res.body = b; return res; } };
  const req = {
    params: { id: ID }, user,
    body: { closureReasonId: 'cr1', resolutionSummary: 'All fixed up nicely' },
    app: { get: (k) => (k === 'websocketService' ? ws : undefined) }
  };
  const notified = [];
  await makeCloseHandler(async () => pool, { pricingDeps: noTz, notify: notify || ((a) => notified.push(a)) })(req, res);
  return { res, pool, notified };
}

test('Complete closure generates the invoice, notifies both websocket audiences and the client', async () => {
  const ws = mkWs();
  const { res, pool, notified } = await run({ ws });
  assert.equal(res.code, undefined, JSON.stringify(res.body));
  assert.equal(res.body.success, true);
  assert.deepEqual(res.body.data.invoice, { id: 'inv-1', invoiceNumber: 'INV-X-0001' });

  const ins = pool.log.find(l => /INSERT INTO invoices/.test(l.sql));
  assert.ok(ins, 'invoice inserted');
  const expected = (await computeRequestPricing(mkPool().query, ID, { deps: noTz })).result;
  assert.equal(expected.totalWithTax, 50);
  const p = ins.params;
  // $16 subtotal, $17 tax_rate, $18 tax_amount, $19 total_amount
  assert.equal(p[15], expected.total);
  assert.equal(p[16], 0);
  assert.equal(p[17], 0);
  assert.equal(p[18], 50);
  assert.equal(p[18], expected.totalWithTax);

  const names = ws.calls.map(c => c[0]);
  assert.deepEqual(names, ['client', 'admins', 'sr']);
  assert.equal(ws.calls[0][1], 'u1');
  assert.equal(ws.calls[0][2].totalAmount, 50);
  assert.equal(ws.calls[1][1].invoiceId, 'inv-1');
  assert.equal(ws.calls[2][3].invoiceGenerated, true);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].event, 'closed');
  assert.equal(notified[0].serviceRequestId, ID);
});

test('missing websocket still closes and invoices (200)', async () => {
  const { res, pool, notified } = await run({ ws: undefined });
  assert.equal(res.code, undefined, JSON.stringify(res.body));
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.invoice.id, 'inv-1');
  assert.ok(pool.log.some(l => /INSERT INTO invoices/.test(l.sql)));
  assert.equal(notified.length, 1);
});

test('non-Complete closure generates no invoice', async () => {
  const ws = mkWs();
  const { res, pool } = await run({ ws, reason: 'Cancelled by client' });
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.invoice, null);
  assert.ok(!pool.log.some(l => /INSERT INTO invoices/.test(l.sql)));
  assert.deepEqual(ws.calls.map(c => c[0]), ['sr']);
});

test('invoice snapshot timeEntries carry isManual per session', async () => {
  for (const manual of [true, false]) {
    const { pool } = await run({ ws: mkWs(), manual });
    const ins = pool.log.find(l => /INSERT INTO invoices/.test(l.sql));
    const bd = ins.params.find(v => v && typeof v === 'object' && !(v instanceof Date) && Array.isArray(v.timeEntries))
      || JSON.parse(ins.params.find(v => typeof v === 'string' && v.includes('"timeEntries"')));
    assert.equal(bd.timeEntries.length, 1);
    assert.equal(bd.timeEntries[0].isManual, manual);
  }
});
