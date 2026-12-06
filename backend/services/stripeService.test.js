import { test } from 'node:test';
import assert from 'node:assert/strict';

// Stripe client refuses to construct without a key; a dummy key is enough
// because signature verification is fully local (HMAC, no network).
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy_key_for_unit_tests';
const { constructWebhookEvent } = await import('./stripeService.js');

test('constructWebhookEvent rejects a forged signature', () => {
  const payload = JSON.stringify({ id: 'evt_test', object: 'event' });
  assert.throws(
    () => constructWebhookEvent(payload, 't=123,v1=deadbeef', 'whsec_test_secret'),
    /signature|Signature|verification|verified/i
  );
});

test('constructWebhookEvent rejects a missing secret', () => {
  const payload = JSON.stringify({ id: 'evt_test', object: 'event' });
  assert.throws(() => constructWebhookEvent(payload, 't=123,v1=deadbeef', undefined));
});

test('createCheckoutSession sends exact Checkout parameters + idempotency key (fake client)', async () => {
  const { createCheckoutSession } = await import('./stripeService.js');
  const calls = [];
  const fake = { checkout: { sessions: { create: async (params, opts) => { calls.push({ params, opts }); return { id: 'cs_fake', url: 'https://checkout.example/x' }; } } } };
  const s = await createCheckoutSession({
    invoiceId: 'i1', invoiceNumber: 'INV-9', businessId: 'b1', amountCents: 12345,
    successUrl: 'https://s', cancelUrl: 'https://c', idempotencyKey: 'k1', expiresAt: 1800000000
  }, fake);
  assert.equal(s.url, 'https://checkout.example/x');
  const { params, opts } = calls[0];
  assert.equal(params.mode, 'payment');
  assert.equal(params.client_reference_id, 'i1');
  assert.deepEqual(params.line_items, [{ quantity: 1, price_data: { currency: 'usd', unit_amount: 12345, product_data: { name: 'Invoice INV-9' } } }]);
  assert.deepEqual(params.payment_intent_data.metadata, { invoiceId: 'i1', invoiceNumber: 'INV-9', businessId: 'b1', source: 'pay_link' });
  assert.equal(params.payment_intent_data.description, 'Invoice INV-9');
  assert.equal(params.success_url, 'https://s');
  assert.equal(params.cancel_url, 'https://c');
  assert.equal(params.expires_at, 1800000000);
  assert.deepEqual(opts, { idempotencyKey: 'k1' });
});

test('createCheckoutSession refuses non-integer / non-positive amounts', async () => {
  const { createCheckoutSession } = await import('./stripeService.js');
  const fake = { checkout: { sessions: { create: async () => { throw new Error('should not be called'); } } } };
  for (const amountCents of [0, -5, 10.5, NaN, '100', undefined]) {
    await assert.rejects(() => createCheckoutSession({ invoiceId: 'i', invoiceNumber: 'n', businessId: 'b', amountCents }, fake), /Invalid checkout amount/);
  }
});
