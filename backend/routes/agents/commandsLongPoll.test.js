import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import commandsRouter, { longPollTuning, parseWaitSeconds } from './commands.js';

const layer = commandsRouter.stack.find(
  (l) => l.route && l.route.path === '/:agent_id/commands' && l.route.methods.get
);
const handler = layer.route.stack[layer.route.stack.length - 1].handle;

let claims;
let duringClaim = null; // optional hook run inside a claim query
let released = null;
let script; // array of row-arrays returned by successive claims; last one repeats

const ROW = { id: 'c1', command_type: 'ping', command_params: {}, requested_by: null, created_at: '2026-01-01T00:00:00Z' };

before(() => {
  mock.method(console, 'log', () => {});
  mock.method(console, 'warn', () => {});
  mock.method(console, 'error', () => {});
  mock.method(pg.Pool.prototype, 'query', async (text, params) => {
    if (/UPDATE agent_commands/.test(text) && /SET status = 'delivered'/.test(text)) {
      claims += 1;
      if (duringClaim) duringClaim();
      const rows = script[Math.min(claims - 1, script.length - 1)];
      return { rows: rows.map((r) => ({ ...r })) };
    }
    if (/SET status = 'pending'/.test(text)) { released = params[0]; return { rows: [] }; }
    return { rows: [] }; // expiry housekeeping
  });
  longPollTuning.intervalMs = 20;
});
after(() => { mock.restoreAll(); longPollTuning.intervalMs = 1000; });
beforeEach(() => { claims = 0; script = [[]]; duringClaim = null; released = null; });

function makeRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.body = null;
  res.writableEnded = false;
  res.destroyed = false;
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.writableEnded = true; return res; };
  return res;
}

function start(agent, wait) {
  const res = makeRes();
  const req = { params: { agent_id: agent }, query: wait === undefined ? {} : { wait } };
  const done = handler(req, res);
  return { res, done };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('no wait param: exactly one claim and immediate response', async () => {
  script = [[ROW]];
  const { res, done } = start('a1');
  await done;
  assert.equal(claims, 1);
  assert.equal(res.body.data.commands.length, 1);
  assert.equal(res.body.data.commands[0].id, 'c1');
});

test('non-numeric, empty, zero and negative wait behave as no wait', async () => {
  for (const w of ['abc', '', '0', '-5', '1.5x']) {
    claims = 0;
    const { res, done } = start('a1', w);
    await done;
    assert.equal(claims, 1, `wait=${w}`);
    assert.deepEqual(res.body.data.commands, []);
  }
});

test('wait is capped at 25 seconds', () => {
  assert.equal(parseWaitSeconds('100'), 25);
  assert.equal(parseWaitSeconds('25'), 25);
  assert.equal(parseWaitSeconds('3'), 3);
  assert.equal(parseWaitSeconds(undefined), 0);
  assert.equal(parseWaitSeconds(['3']), 0);
});

test('command appearing on the 2nd claim is returned promptly', async () => {
  script = [[], [ROW]];
  const t0 = Date.now();
  const { res, done } = start('a1', '3');
  await done;
  assert.equal(claims, 2);
  assert.equal(res.body.data.commands.length, 1);
  assert.ok(Date.now() - t0 < 1000);
});

test('no command: empty list after the deadline, several claims made', async () => {
  const t0 = Date.now();
  const { res, done } = start('a1', '1');
  await done;
  const took = Date.now() - t0;
  assert.ok(took >= 900 && took < 2000, `took ${took}`);
  assert.ok(claims > 2);
  assert.equal(res.body.success, true);
  assert.deepEqual(res.body.data.commands, []);
});

test('client close stops further claims and sends nothing', async () => {
  const { res, done } = start('a1', '5');
  await sleep(100);
  res.emit('close');
  await done;
  const after = claims;
  await sleep(100);
  assert.equal(claims, after);
  assert.equal(res.body, null);
});

test('a second long-poll for the same agent ends the first with an empty list', async () => {
  const first = start('a1', '5');
  await sleep(60);
  script = [[], [], [], [], [], [], [], [], [], [], [ROW]];
  claims = 0;
  const second = start('a1', '1');
  await first.done;
  assert.deepEqual(first.res.body.data.commands, []);
  assert.equal(second.res.body, null, 'second still waiting');
  second.res.emit('close');
  await second.done;
});

test('a different agent is not cancelled by another agent poll', async () => {
  const first = start('a1', '1');
  await sleep(60);
  const second = start('a2', '1');
  await sleep(60);
  assert.equal(first.res.body, null);
  first.res.emit('close');
  second.res.emit('close');
  await Promise.all([first.done, second.done]);
});

test('agent hangs up while a claim is in flight: claimed commands go back to pending', async () => {
  script = [[], [ROW]];
  let res;
  duringClaim = () => { if (claims === 2) res.emit('close'); }; // hang up inside the 2nd claim
  const started = start('a9', '5');
  res = started.res;
  await started.done;
  assert.equal(res.body, null);
  assert.deepEqual(released, ['c1']);
});
