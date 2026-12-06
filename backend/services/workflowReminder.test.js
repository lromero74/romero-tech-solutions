import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  reminderStillApplies,
  guardReminder,
  handleServiceRequestAcknowledged,
  handleServiceRequestStarted
} from './workflowService.js';

const base = { status_name: 'Submitted', acknowledged_at: null, started_at: null, closed_at: null, soft_delete: false };

test('prod case: Acknowledged + acknowledged_at set => acknowledgment reminder does not apply', () => {
  const d = reminderStillApplies({ ...base, status_name: 'Acknowledged', acknowledged_at: new Date() }, 'acknowledgment');
  assert.equal(d.applies, false);
  assert.equal(d.targetState, 'acknowledged');
});

test('genuinely unacknowledged => reminder still applies', () => {
  assert.equal(reminderStillApplies(base, 'acknowledgment').applies, true);
  assert.equal(reminderStillApplies({ ...base, status_name: 'Assigned' }, 'acknowledgment').applies, true);
});

test('start reminder: acknowledged-not-started applies; started/closed/cancelled/deleted do not', () => {
  const ack = { ...base, status_name: 'Acknowledged', acknowledged_at: new Date() };
  assert.equal(reminderStillApplies(ack, 'start').applies, true);
  assert.equal(reminderStillApplies({ ...ack, started_at: new Date() }, 'start').targetState, 'started');
  assert.equal(reminderStillApplies({ ...ack, closed_at: new Date() }, 'start').targetState, 'closed');
  assert.equal(reminderStillApplies({ ...ack, status_name: 'Cancelled' }, 'start').targetState, 'cancelled');
  assert.equal(reminderStillApplies({ ...ack, soft_delete: true }, 'start').applies, false);
});

test('ack reminder: started, closed, cancelled, soft-deleted, missing all suppress', () => {
  assert.equal(reminderStillApplies({ ...base, status_name: 'Started' }, 'acknowledgment').targetState, 'started');
  assert.equal(reminderStillApplies({ ...base, status_name: 'Closed' }, 'acknowledgment').targetState, 'closed');
  assert.equal(reminderStillApplies({ ...base, status_name: 'Cancelled' }, 'acknowledgment').targetState, 'cancelled');
  assert.equal(reminderStillApplies({ ...base, soft_delete: true }, 'acknowledgment').applies, false);
  assert.equal(reminderStillApplies(undefined, 'acknowledgment').applies, false);
});

const fakePool = (srRow, calls) => ({
  query: async (sql, params) => {
    calls.push({ sql, params });
    if (/FROM service_requests sr/.test(sql)) return { rows: srRow ? [srRow] : [] };
    return { rows: [] };
  }
});

test('guardReminder: prod case reconciles workflow row, returns false', async () => {
  const calls = [];
  const at = new Date('2026-12-01T10:00:00Z');
  const pool = fakePool({ ...base, status_name: 'Acknowledged', acknowledged_at: at, acknowledged_by_employee_id: 'emp-1' }, calls);
  assert.equal(await guardReminder('sr-1', 'acknowledgment', pool), false);
  const upd = calls.find(c => /UPDATE service_request_workflow_state/.test(c.sql));
  assert.ok(upd);
  assert.match(upd.sql, /next_scheduled_action = NULL/);
  assert.deepEqual(upd.params, ['sr-1', 'acknowledged', 'emp-1', at, null]);
});

test('guardReminder: unacknowledged sends and does not touch workflow row', async () => {
  const calls = [];
  assert.equal(await guardReminder('sr-2', 'acknowledgment', fakePool(base, calls)), true);
  assert.equal(calls.some(c => /UPDATE/.test(c.sql)), false);
});

test('guardReminder: closed/cancelled clear schedule with terminal state', async () => {
  for (const [row, state] of [[{ ...base, closed_at: new Date() }, 'closed'], [{ ...base, status_name: 'Cancelled' }, 'cancelled']]) {
    const calls = [];
    assert.equal(await guardReminder('sr-3', 'start', fakePool(row, calls)), false);
    assert.equal(calls.find(c => /UPDATE/.test(c.sql)).params[1], state);
  }
});

test('handleServiceRequestAcknowledged: already-advanced workflow => skipped, no further queries/emails', async () => {
  const calls = [];
  const pool = { query: async (sql, params) => { calls.push(sql); return { rows: [] }; } };
  const r = await handleServiceRequestAcknowledged('sr-1', 'emp-1', pool);
  assert.deepEqual(r, { skipped: true });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /current_state = ANY/);
});

test('handleServiceRequestStarted: already-started workflow => skipped', async () => {
  const pool = { query: async () => ({ rows: [] }) };
  assert.deepEqual(await handleServiceRequestStarted('sr-1', 'emp-1', pool), { skipped: true });
});

test('advanceWorkflow: handler failure is swallowed (acknowledge response must still succeed)', async () => {
  const { advanceWorkflow } = await import('../routes/admin/serviceRequests/lifecycle.js');
  await assert.doesNotReject(advanceWorkflow(async () => { throw new Error('SES down'); }, 'sr-1', 'emp-1', 'acknowledge'));
});
