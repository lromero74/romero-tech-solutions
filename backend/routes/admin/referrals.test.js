import { test } from 'node:test';
import assert from 'node:assert/strict';
const { default: router, buildHandlers, ROUTE_TABLE, clampPaging } = await import('./referrals.js');

const ID = '11111111-1111-1111-1111-111111111111';
const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };
const mk = (svc = {}) => {
  const calls = [];
  const rec = (name, ret) => async (q, ...a) => { calls.push([name, ...a]); return ret; };
  const handlers = buildHandlers({
    getPool: async () => ({ query: async () => ({ rows: [] }) }),
    svc: {
      listReferralsForAdmin: rec('list', [{ id: ID }]),
      approveReferral: rec('approve', { ok: true, granted: true }),
      rejectReferral: rec('reject', { ok: true }),
      voidReward: rec('void', { ok: true }),
      getReferralSettings: rec('get', { enabled: true }),
      validateReferralSettingsInput: (i) => (i && i.enabled === true ? { ok: true, settings: i } : { ok: false, errors: ['bad'] }),
      saveReferralSettings: async (q, s) => ({ ok: true, value: s }),
      ...svc
    }
  });
  return { handlers, calls };
};

test('every route sits behind authMiddleware + the exact RBAC key + handler', () => {
  const expected = {
    'get /': 'view.referrals.enable', 'get /settings': 'view.referrals.enable',
    'put /settings': 'manage.referrals.enable', 'post /rewards/:id/void': 'manage.referrals.enable',
    'post /:id/approve': 'manage.referrals.enable', 'post /:id/reject': 'manage.referrals.enable'
  };
  assert.deepEqual(Object.fromEntries(ROUTE_TABLE.map(([m, p, k]) => [`${m} ${p}`, k])), expected);
  for (const [m, p] of ROUTE_TABLE) {
    const layer = router.stack.find((l) => l.route && l.route.path === p && l.route.methods[m]);
    assert.ok(layer, `${m} ${p} mounted`);
    assert.equal(layer.route.stack.length, 3, 'auth + permission + handler');
  }
  const paths = router.stack.map((l) => l.route.path);
  assert.ok(paths.indexOf('/settings') < paths.indexOf('/:id/approve'));
});

test('permission middleware returns 403 when the role lacks the key (service denies)', async () => {
  const { permissionService } = await import('../../services/permissionService.js');
  const { requirePermission } = await import('../../middleware/permissionMiddleware.js');
  const orig = { c: permissionService.checkPermission, r: permissionService.getUserRoles, l: permissionService.logPermissionAttempt };
  const asked = [];
  permissionService.checkPermission = async (id, key) => { asked.push(key); return false; };
  permissionService.getUserRoles = async () => [];
  permissionService.logPermissionAttempt = async () => {};
  try {
    const res = mkRes(); let nexted = false;
    await quiet(() => requirePermission('manage.referrals.enable')({ session: { userId: 'e1' }, params: {}, headers: {}, ip: '1.1.1.1', method: 'POST', originalUrl: '/x' }, res, () => { nexted = true; }));
    assert.equal(res.statusCode, 403);
    assert.equal(nexted, false);
    assert.ok(asked.includes('manage.referrals.enable'));
  } finally { permissionService.checkPermission = orig.c; permissionService.getUserRoles = orig.r; permissionService.logPermissionAttempt = orig.l; }
});

test('limit/offset clamping and status filter', async () => {
  assert.deepEqual(clampPaging({ limit: '9999', offset: '-5' }), { limit: 200, offset: 0 });
  assert.deepEqual(clampPaging({ limit: '0', offset: 'abc' }), { limit: 50, offset: 0 });
  assert.deepEqual(clampPaging({ limit: '-3' }), { limit: 1, offset: 0 });
  const { handlers, calls } = mk();
  const res = mkRes();
  await handlers.list({ query: { limit: '9999', status: 'needs_review' } }, res);
  assert.equal(res.body.success, true);
  assert.deepEqual(calls[0][1], { status: 'needs_review', limit: 200, offset: 0 });
  const bad = mkRes();
  await handlers.list({ query: { status: "x'; DROP TABLE referrals;--" } }, bad);
  assert.equal(bad.statusCode, 400);
  const empty = mkRes();
  await handlers.list({ query: { status: '' } }, empty);
  assert.equal(empty.statusCode, 200);
  const arr = mkRes();
  await handlers.list({ query: { status: ['a', 'b'] } }, arr);
  assert.equal(arr.statusCode, 400);
});

test('invalid UUID is 400 for approve/reject/void and the service is never called', async () => {
  const { handlers, calls } = mk();
  for (const name of ['approve', 'reject', 'voidReward']) {
    const res = mkRes();
    await handlers[name]({ params: { id: 'not-a-uuid' }, body: { reason: 'valid reason' }, user: { id: 'e1' } }, res);
    assert.equal(res.statusCode, 400, name);
  }
  assert.equal(calls.length, 0);
});

test('reason length 3..500 enforced (trimmed); actor is the authenticated employee', async () => {
  const { handlers, calls } = mk();
  for (const reason of [undefined, 5, '  ab ', '', 'x'.repeat(501), { a: 1 }]) {
    for (const name of ['reject', 'voidReward']) {
      const res = mkRes();
      await handlers[name]({ params: { id: ID }, body: { reason }, user: { id: 'e1' } }, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.code, 'INVALID_REASON');
    }
  }
  assert.equal(calls.length, 0);
  const ok = mkRes();
  await handlers.reject({ params: { id: ID }, body: { reason: 'abc', actorId: 'spoof' }, user: { id: 'e1' } }, ok);
  assert.equal(ok.body.success, true);
  assert.equal(calls[0][2].actorId, 'e1');
  const ok2 = mkRes();
  await handlers.approve({ params: { id: ID }, body: {}, user: { id: 'e2' } }, ok2);
  assert.equal(calls[1][2].actorId, 'e2');
  assert.equal(ok2.body.success, true);
});

test('service refusals map to 404/409 with the standard shape', async () => {
  const { handlers } = mk({ approveReferral: async () => ({ ok: false, reason: 'not_found' }), rejectReferral: async () => ({ ok: false, reason: 'not_rejectable' }) });
  const a = mkRes(); await handlers.approve({ params: { id: ID }, user: { id: 'e' } }, a);
  assert.equal(a.statusCode, 404);
  const r = mkRes(); await handlers.reject({ params: { id: ID }, body: { reason: 'abcd' }, user: { id: 'e' } }, r);
  assert.equal(r.statusCode, 409);
  assert.equal(r.body.success, false);
});

test('settings: invalid body is 400 with errors list; valid saves', async () => {
  const { handlers } = mk();
  const bad = mkRes(); await handlers.putSettings({ body: { enabled: 'yes' } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(bad.body.errors, ['bad']);
  const good = mkRes(); await handlers.putSettings({ body: { enabled: true } }, good);
  assert.deepEqual(good.body, { success: true, data: { enabled: true } });
  const get = mkRes(); await handlers.getSettings({}, get);
  assert.equal(get.body.data.enabled, true);
});

test('internal errors are 500 without leaking details', async () => {
  const { handlers } = mk({ getReferralSettings: async () => { throw new Error('pg secret'); } });
  const res = mkRes(); await quiet(() => handlers.getSettings({}, res));
  assert.equal(res.statusCode, 500);
  assert.ok(!JSON.stringify(res.body).includes('secret'));
});

test('list reconciles orphaned reward claims (all users) before reading, and a reconcile failure never breaks the list', async () => {
  const order = [];
  const calls = [];
  const h = buildHandlers({
    getPool: async () => ({ query: async () => ({ rows: [] }) }),
    reconcile: async (q, opts) => { order.push('reconcile'); calls.push(opts); },
    svc: { listReferralsForAdmin: async () => { order.push('list'); return [{ id: ID }]; } }
  });
  const res = mkRes();
  await h.list({ query: {} }, res);
  assert.deepEqual(order, ['reconcile', 'list']);
  assert.deepEqual(calls[0] ?? {}, {});
  assert.equal(res.body.success, true);
  const h2 = buildHandlers({
    getPool: async () => ({ query: async () => ({ rows: [] }) }),
    reconcile: async () => { throw new Error('boom'); },
    svc: { listReferralsForAdmin: async () => [{ id: ID }] }
  });
  const res2 = mkRes();
  await quiet(() => h2.list({ query: {} }, res2));
  assert.equal(res2.statusCode, 200);
  assert.deepEqual(res2.body.data, [{ id: ID }]);
});
