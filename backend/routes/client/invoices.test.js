import { test } from 'node:test';
import assert from 'node:assert/strict';
import invoicesRouter, { buildInvoiceDetailPayload, stripInternalOverrideNotes, makeClientInvoiceDetailHandler } from './invoices.js';

test('client invoice detail returns client_name + manual start instants only (no reasons, no raw names)', async () => {
  const log = [];
  const pool = { query: async (sql, params) => {
    log.push({ sql, params });
    if (/FROM invoices i/.test(sql)) return { rows: [{ id: 'inv1', service_request_id: 'sr1', client_first_name: 'Ann', client_last_name: 'Lee', actual_hours_breakdown: null }] };
    if (/FROM service_request_time_entries/.test(sql)) return { rows: [{ start_time: new Date('2026-12-07T02:00:00Z') }] };
    return { rows: [] };
  } };
  const res = { status(s) { res.code = s; return res; }, json(b) { res.body = b; return res; } };
  await makeClientInvoiceDetailHandler(async () => pool)({ params: { id: 'inv1' }, user: { clientId: 'u1' } }, res);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.invoice.client_name, 'Ann Lee');
  assert.ok(!('client_first_name' in res.body.data.invoice));
  assert.deepEqual(res.body.data.manualEntryStarts, ['2026-12-07T02:00:00.000Z']);
  const q = log.find(l => /FROM service_request_time_entries/.test(l.sql));
  assert.ok(!/reason|manual_by/.test(q.sql));
  assert.ok(!JSON.stringify(res.body).includes('manual_reason'));
});

// Past invoices keep their stored snapshots: the detail payload must return
// them byte-for-byte and never recompute from current rates/tiers/offer.
test('stored invoice snapshots are returned untouched (not recomputed)', () => {
  const originalCostEstimate = {
    baseRate: 75, total: 0, subtotal: 112.5, firstHourDiscount: 112.5,
    firstHourCompBreakdown: [{ tierName: 'Premium', multiplier: 1.5, hours: 1, discount: 112.5 }],
    breakdown: [{ tierName: 'Premium', multiplier: 1.5, hours: 1, cost: 112.5 }], isFirstRequest: true
  };
  const actualHoursBreakdown = { standard: { actualMinutes: 10, actualHours: '0.17', roundedHours: '0.00' } };
  const row = {
    id: 'inv1', total_amount: '0.00', base_hourly_rate: '75.00',
    original_cost_estimate: originalCostEstimate,
    actual_hours_breakdown: actualHoursBreakdown
  };
  const before = JSON.stringify(row);
  const payload = buildInvoiceDetailPayload(row, { company_name: 'RTS' });
  assert.equal(payload.costEstimate, originalCostEstimate);
  assert.equal(payload.actualHoursBreakdown, actualHoursBreakdown);
  assert.equal(payload.invoice, row);
  assert.equal(JSON.stringify(row), before);
  assert.deepEqual(payload.companyInfo, { company_name: 'RTS' });
});

test('missing snapshots are null, not recalculated', () => {
  const payload = buildInvoiceDetailPayload({ id: 'inv2' }, {});
  assert.equal(payload.costEstimate, null);
  assert.equal(payload.actualHoursBreakdown, null);
});

test('client invoices router no longer carries a private cost calculator', () => {
  const routes = invoicesRouter.stack.filter(l => l.route).map(l => l.route.path).sort();
  assert.deepEqual(routes, ['/', '/:id', '/summary/stats']);
});

test('client payload never exposes the internal override reason or who set it', () => {
  const bd = {
    billableMinutes: 90,
    override: { applied: true, firstHourPrice: 0, laterHourRate: 150, reason: 'internal note', setByName: 'Boss', setAt: 'x' }
  };
  const row = { id: 'i3', actual_hours_breakdown: bd };
  const p = buildInvoiceDetailPayload(row, {});
  assert.deepEqual(p.actualHoursBreakdown.override, { applied: true, firstHourPrice: 0, laterHourRate: 150 });
  assert.deepEqual(p.invoice.actual_hours_breakdown.override, { applied: true, firstHourPrice: 0, laterHourRate: 150 });
  assert.ok(!JSON.stringify(p).includes('internal note'));
  assert.equal(bd.override.reason, 'internal note', 'stored snapshot is not mutated');
  assert.equal(stripInternalOverrideNotes(null), null);
});
