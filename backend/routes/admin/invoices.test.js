import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeAdminInvoiceDetailHandler } from './invoices.js';

const mkPool = ({ row, starts = [] }) => {
  const log = [];
  return {
    log,
    query: async (sql, params) => {
      log.push({ sql, params });
      if (/FROM invoices i/.test(sql)) return { rows: row ? [row] : [] };
      if (/FROM service_request_time_entries/.test(sql)) return { rows: starts.map(s => ({ start_time: s })) };
      if (/company_settings/.test(sql)) return { rows: [{ setting_key: 'company_name', setting_value: 'RTS' }] };
      return { rows: [] };
    }
  };
};
const call = async (pool, id = 'inv1') => {
  const res = { status(s) { res.code = s; return res; }, json(b) { res.body = b; return res; } };
  await makeAdminInvoiceDetailHandler(async () => pool)({ params: { id } }, res);
  return res;
};

test('admin invoice detail returns client_name (no raw name columns) and manualEntryStarts', async () => {
  const pool = mkPool({
    row: { id: 'inv1', service_request_id: 'sr1', business_name: 'Individual: a@b.c', is_individual: true,
      client_first_name: ' Ann ', client_last_name: 'Lee', actual_hours_breakdown: null },
    starts: [new Date('2026-12-07T02:00:00Z')]
  });
  const res = await call(pool);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.invoice.client_name, 'Ann Lee');
  assert.ok(!('client_first_name' in res.body.data.invoice));
  assert.deepEqual(res.body.data.manualEntryStarts, ['2026-12-07T02:00:00.000Z']);
  const q = pool.log.find(l => /FROM service_request_time_entries/.test(l.sql));
  assert.deepEqual(q.params, ['sr1']);
  assert.ok(!/reason/.test(q.sql), 'reason never selected');
});

test('admin invoice detail: empty names give null client_name; 404 when missing', async () => {
  const res = await call(mkPool({ row: { id: 'i', service_request_id: 's', client_first_name: '', client_last_name: null } }));
  assert.equal(res.body.data.invoice.client_name, null);
  assert.deepEqual(res.body.data.manualEntryStarts, []);
  const nf = await call(mkPool({ row: null }));
  assert.equal(nf.code, 404);
});
