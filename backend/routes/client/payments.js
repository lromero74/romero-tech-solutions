import express from 'express';
import { getPool } from '../../config/database.js';
import { authMiddleware } from '../../middleware/authMiddleware.js';
import { clientContextMiddleware } from '../../middleware/clientMiddleware.js';
import {
  createOrGetCustomer,
  createPaymentIntent,
  getPaymentIntent,
  constructWebhookEvent,
  getPaymentMethod,
} from '../../services/stripeService.js';
import { qualifyReferralOnInvoicePaid, voidRewardsForInvoice } from '../../services/referralService.js';
import { sendNotificationToEmployees } from '../pushRoutes.js';
import { websocketService } from '../../services/websocketService.js';

// Create composite middleware for client routes
const authenticateClient = [authMiddleware, clientContextMiddleware];

const router = express.Router();

/**
 * Create a payment intent for an invoice
 * POST /api/client/payments/create-intent
 */
router.post('/create-intent', authenticateClient, async (req, res) => {
  const pool = await getPool();
  const { invoiceId } = req.body;
  const clientId = req.user.clientId;

  // Get a client from the pool for transaction
  const client = await pool.connect();

  try {
    // Start transaction
    await client.query('BEGIN');

    // Get invoice details and verify ownership WITH ROW LOCK
    const invoiceQuery = await client.query(
      `
      SELECT
        i.*,
        b.business_name,
        u.email as user_email,
        u.first_name,
        u.last_name
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN users u ON b.id = u.business_id
      WHERE i.id = $1
        AND u.id = $2
        AND i.payment_status != 'paid'
      FOR UPDATE OF i
      `,
      [invoiceId, clientId]
    );

    if (invoiceQuery.rows.length === 0) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(404).json({
        success: false,
        error: 'Invoice not found or already paid',
      });
    }

    const invoice = invoiceQuery.rows[0];

    // Get or create Stripe customer (invoice is already locked by FOR UPDATE)
    let customer;
    if (invoice.stripe_customer_id) {
      // Use existing customer ID from invoice
      console.log(`✅ Using existing Stripe customer from invoice: ${invoice.stripe_customer_id}`);
      const Stripe = (await import('stripe')).default;
      const stripeInstance = new Stripe(process.env.STRIPE_SECRET_KEY);
      customer = await stripeInstance.customers.retrieve(invoice.stripe_customer_id);
    } else {
      // Create or find customer
      customer = await createOrGetCustomer({
        email: invoice.user_email,
        name: `${invoice.first_name} ${invoice.last_name}`,
        metadata: {
          businessId: invoice.business_id,
          userId: clientId,
        },
      });

      // Store customer ID in invoice for future use
      await client.query(
        `UPDATE invoices SET stripe_customer_id = $1 WHERE id = $2`,
        [customer.id, invoiceId]
      );
      console.log(`✅ Stored Stripe customer ID in invoice: ${customer.id}`);
    }

    // Check if we can reuse existing payment intent
    let paymentIntent;
    if (invoice.stripe_payment_intent_id) {
      try {
        const existingPI = await getPaymentIntent(invoice.stripe_payment_intent_id);

        // Reuse if it's still waiting for payment method (not attempted yet)
        if (existingPI.status === 'requires_payment_method' && existingPI.amount === Math.round(parseFloat(invoice.total_amount) * 100)) {
          console.log(`♻️ Reusing existing payment intent: ${invoice.stripe_payment_intent_id}`);
          paymentIntent = existingPI;
        }
        // Cancel if it was started but not completed
        else if (existingPI.status !== 'succeeded' && existingPI.status !== 'processing' && existingPI.status !== 'canceled') {
          console.log(`🔄 Canceling stale payment intent (status: ${existingPI.status}): ${invoice.stripe_payment_intent_id}`);
          const { cancelPaymentIntent } = await import('../../services/stripeService.js');
          await cancelPaymentIntent(invoice.stripe_payment_intent_id);
          paymentIntent = null; // Will create new one below
        } else {
          console.log(`ℹ️ Previous payment intent status: ${existingPI.status}`);
          paymentIntent = null; // Will create new one below
        }
      } catch (error) {
        console.warn('⚠️ Could not check previous payment intent:', error.message);
        paymentIntent = null; // Will create new one below
      }
    }

    // Create new payment intent only if we don't have a reusable one
    if (!paymentIntent) {
      paymentIntent = await createPaymentIntent({
        amount: parseFloat(invoice.total_amount),
        currency: 'usd',
        customerId: customer.id,
        invoiceId: invoice.id,
        description: `Invoice ${invoice.invoice_number} - ${invoice.business_name}`,
        metadata: {
          invoiceNumber: invoice.invoice_number,
          businessId: invoice.business_id,
          userId: clientId,
        },
      });
    }

    // Update invoice with payment intent ID if it changed
    if (invoice.stripe_payment_intent_id !== paymentIntent.id) {
      console.log(`💳 Updating invoice ${invoiceId} with payment intent: ${paymentIntent.id}`);
      const updateResult = await client.query(
        `
        UPDATE invoices
        SET stripe_payment_intent_id = $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
        RETURNING id, invoice_number, stripe_payment_intent_id
        `,
        [paymentIntent.id, invoiceId]
      );

      if (updateResult.rows.length > 0) {
        console.log(`✅ Invoice updated with new payment intent:`, updateResult.rows[0]);
      } else {
        console.error(`❌ Failed to update invoice ${invoiceId} - no rows affected`);
      }
    } else {
      console.log(`✓ Invoice already has correct payment intent ID`);
    }

    // Commit transaction
    await client.query('COMMIT');
    client.release();

    res.json({
      success: true,
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
    });
  } catch (error) {
    console.error('❌ Error creating payment intent:', error);

    // Rollback transaction on error
    try {
      await client.query('ROLLBACK');
      client.release();
    } catch (rollbackError) {
      console.error('❌ Error rolling back transaction:', rollbackError);
    }

    res.status(500).json({
      success: false,
      error: 'Failed to create payment intent',
      message: error.message,
    });
  }
});

/**
 * Get payment status for an invoice
 * GET /api/client/payments/status/:invoiceId
 */
router.get('/status/:invoiceId', authenticateClient, async (req, res) => {
  const pool = await getPool();
  const { invoiceId } = req.params;
  const clientId = req.user.clientId;

  try {
    // Get invoice and verify ownership
    const invoiceQuery = await pool.query(
      `
      SELECT
        i.id,
        i.invoice_number,
        i.total_amount,
        i.payment_status,
        i.payment_date,
        i.stripe_payment_intent_id,
        i.stripe_charge_id,
        i.payment_method
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN users u ON b.id = u.business_id
      WHERE i.id = $1 AND u.id = $2
      `,
      [invoiceId, clientId]
    );

    if (invoiceQuery.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Invoice not found',
      });
    }

    const invoice = invoiceQuery.rows[0];

    // If there's a payment intent, get its latest status from Stripe
    let paymentIntentStatus = null;
    if (invoice.stripe_payment_intent_id) {
      try {
        const paymentIntent = await getPaymentIntent(
          invoice.stripe_payment_intent_id
        );
        paymentIntentStatus = {
          status: paymentIntent.status,
          amount: paymentIntent.amount / 100,
          currency: paymentIntent.currency,
        };
      } catch (error) {
        console.error('Error fetching payment intent:', error);
      }
    }

    res.json({
      success: true,
      invoice: {
        id: invoice.id,
        invoiceNumber: invoice.invoice_number,
        totalAmount: invoice.total_amount,
        paymentStatus: invoice.payment_status,
        paymentDate: invoice.payment_date,
        paymentMethod: invoice.payment_method,
      },
      paymentIntent: paymentIntentStatus,
    });
  } catch (error) {
    console.error('❌ Error getting payment status:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get payment status',
      message: error.message,
    });
  }
});

/**
 * Sync payment status with Stripe (for dev/test when webhooks aren't available)
 * POST /api/client/payments/sync-status/:invoiceId
 */
router.post('/sync-status/:invoiceId', authenticateClient, async (req, res) => {
  const pool = await getPool();
  const { invoiceId } = req.params;
  const clientId = req.user.clientId;

  try {
    // Get invoice and verify ownership
    const invoiceQuery = await pool.query(
      `
      SELECT
        i.id,
        i.invoice_number,
        i.payment_status,
        i.stripe_payment_intent_id
      FROM invoices i
      JOIN businesses b ON i.business_id = b.id
      JOIN users u ON b.id = u.business_id
      WHERE i.id = $1 AND u.id = $2
      `,
      [invoiceId, clientId]
    );

    if (invoiceQuery.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Invoice not found',
      });
    }

    const invoice = invoiceQuery.rows[0];

    // If no payment intent, nothing to sync
    if (!invoice.stripe_payment_intent_id) {
      return res.json({
        success: true,
        message: 'No payment intent to sync',
        paymentStatus: invoice.payment_status,
      });
    }

    // Get latest status from Stripe
    const paymentIntent = await getPaymentIntent(invoice.stripe_payment_intent_id);

    console.log(`🔄 Syncing payment status for invoice ${invoice.invoice_number}: ${paymentIntent.status}`);

    // Update invoice based on Stripe status
    if (paymentIntent.status === 'succeeded' && invoice.payment_status !== 'paid') {
      await pool.query(
        `
        UPDATE invoices
        SET
          payment_status = 'paid',
          payment_date = CURRENT_TIMESTAMP,
          stripe_charge_id = $1,
          payment_method = $2,
          stripe_payment_method_id = $3,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $4
        `,
        [
          paymentIntent.latest_charge,
          paymentIntent.payment_method_types?.[0] || 'card',
          paymentIntent.payment_method,
          invoiceId,
        ]
      );

      console.log(`✅ Updated invoice ${invoice.invoice_number} to paid`);

      // Get invoice details for notifications
      const invoiceDetails = await pool.query(
        `
        SELECT i.*, b.business_name, u.id as user_id
        FROM invoices i
        JOIN businesses b ON i.business_id = b.id
        JOIN users u ON b.id = u.business_id
        WHERE i.id = $1
        `,
        [invoiceId]
      );

      if (invoiceDetails.rows.length > 0) {
        const invoiceData = invoiceDetails.rows[0];

        // Send push notifications to employees who subscribed to invoice_paid notifications
        try {
          await sendNotificationToEmployees('invoice_paid', {
            title: '💰 Invoice Paid',
            body: `Invoice ${invoice.invoice_number} for ${invoiceData.business_name} has been paid - $${parseFloat(invoiceData.total_amount).toFixed(2)}`,
            icon: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
            badge: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
            data: {
              type: 'invoice_paid',
              invoiceId: invoiceId,
              invoiceNumber: invoice.invoice_number,
              amount: invoiceData.total_amount,
              timestamp: Date.now()
            }
          }, 'receive.notifications.invoice_paid');
          console.log(`📢 Sent invoice_paid push notifications`);
        } catch (notifError) {
          console.error('⚠️ Failed to send push notifications:', notifError);
        }

        // Broadcast to admins via WebSocket
        websocketService.broadcastInvoiceUpdateToAdmins({
          invoiceId: invoiceId,
          invoiceNumber: invoice.invoice_number,
          totalAmount: invoiceData.total_amount,
          paymentStatus: 'paid',
          type: 'invoice_paid'
        });

        // Notify the specific client via WebSocket
        websocketService.notifyClientOfInvoiceUpdate(invoiceData.user_id, {
          invoiceId: invoiceId,
          invoiceNumber: invoice.invoice_number,
          totalAmount: invoiceData.total_amount,
          paymentStatus: 'paid',
          type: 'invoice_paid'
        });
      }

      // Referral qualification is idempotent and never throws; the webhook may arrive later or never.
      await qualifyReferralAfterPayment(paymentIntent, 'marked_paid', { pool });

      return res.json({
        success: true,
        message: 'Invoice updated to paid',
        paymentStatus: 'paid',
        stripeStatus: paymentIntent.status,
      });
    }

    res.json({
      success: true,
      message: 'Invoice status is up to date',
      paymentStatus: invoice.payment_status,
      stripeStatus: paymentIntent.status,
    });
  } catch (error) {
    console.error('❌ Error syncing payment status:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to sync payment status',
      message: error.message,
    });
  }
});

/**
 * Push + WebSocket notifications for a paid invoice (shared by the portal and pay-link paths).
 * invoiceData needs id, invoice_number, total_amount, business_name; user_id may be null (no client user).
 */
async function notifyInvoicePaid(invoiceData) {
  // Send push notifications to employees who subscribed to invoice_paid notifications
  try {
    await sendNotificationToEmployees('invoice_paid', {
      title: '💰 Invoice Paid',
      body: `Invoice ${invoiceData.invoice_number} for ${invoiceData.business_name} has been paid - $${parseFloat(invoiceData.total_amount).toFixed(2)}`,
      icon: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
      badge: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
      data: {
        type: 'invoice_paid',
        invoiceId: invoiceData.id,
        invoiceNumber: invoiceData.invoice_number,
        amount: invoiceData.total_amount,
        timestamp: Date.now()
      }
    }, 'receive.notifications.invoice_paid');
    console.log(`📢 Sent invoice_paid push notifications via webhook`);
  } catch (notifError) {
    console.error('⚠️ Failed to send push notifications:', notifError);
  }

  // Broadcast to admins via WebSocket
  websocketService.broadcastInvoiceUpdateToAdmins({
    invoiceId: invoiceData.id,
    invoiceNumber: invoiceData.invoice_number,
    totalAmount: invoiceData.total_amount,
    paymentStatus: 'paid',
    type: 'invoice_paid'
  });

  // Notify the specific client via WebSocket
  if (invoiceData.user_id) {
    websocketService.notifyClientOfInvoiceUpdate(invoiceData.user_id, {
      invoiceId: invoiceData.id,
      invoiceNumber: invoiceData.invoice_number,
      totalAmount: invoiceData.total_amount,
      paymentStatus: 'paid',
      type: 'invoice_paid'
    });
  }
}

/**
 * Money was taken but the invoice was not (or was already) marked paid: tell admins loudly (push + websocket,
 * same channels as notifyInvoicePaid, distinct type 'payment_attention'). Never throws.
 */
async function notifyPaymentAttention({ invoiceId, invoiceNumber, paymentIntentId, reason, message }) {
  try {
    await sendNotificationToEmployees('invoice_paid', {
      title: '🚨 Payment needs attention',
      body: message,
      icon: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
      badge: '/D629A5B3-F368-455F-9D3E-4EBDC4222F46.png',
      data: { type: 'payment_attention', reason, invoiceId, invoiceNumber, timestamp: Date.now() }
    }, 'receive.notifications.invoice_paid');
  } catch (e) {
    console.error('⚠️ Failed to send payment_attention push:', e?.message);
  }
  try {
    websocketService.broadcastInvoiceUpdateToAdmins({
      invoiceId, invoiceNumber, type: 'payment_attention', reason, message
    });
  } catch (e) {
    console.error('⚠️ Failed to broadcast payment_attention:', e?.message);
  }
}

async function raisePaymentAttention(alert, logger, payload) {
  logger.error(payload.logLine);
  try { await alert(payload); } catch { /* alerting must never break the webhook */ }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Mark an invoice paid from a succeeded PaymentIntent whose id is not stored on any invoice
 * (public pay-link / Checkout). Only when amount_received (cents) === round(total*100), currency usd and the
 * invoice is not already paid/comped. One guarded UPDATE => duplicate deliveries change nothing.
 */
async function markPaidFromMetadata(paymentIntent, { pool, notify, logger, alert = notifyPaymentAttention }) {
  const invoiceId = paymentIntent.metadata?.invoiceId;
  if (typeof invoiceId !== 'string' || !UUID_RE.test(invoiceId)) return { outcome: 'no_invoice' };
  if (String(paymentIntent.currency).toLowerCase() !== 'usd') {
    logger.warn(`🚨 PAY-LINK CURRENCY MISMATCH: pi=${paymentIntent.id} invoice=${invoiceId} currency=${paymentIntent.currency} - NOT marked paid`);
    await raisePaymentAttention(alert, logger, { invoiceId, paymentIntentId: paymentIntent.id, reason: 'currency_mismatch',
      message: `Payment ${paymentIntent.id} was taken in ${paymentIntent.currency} for an invoice - NOT marked paid; review/refund.`,
      logLine: `🚨 PAYMENT ATTENTION: currency_mismatch pi=${paymentIntent.id} invoice=${invoiceId} - refund/review needed` });
    return { outcome: 'currency_mismatch' };
  }
  const received = paymentIntent.amount_received;
  if (!Number.isInteger(received) || received <= 0) {
    logger.warn(`🚨 PAY-LINK AMOUNT MISMATCH: pi=${paymentIntent.id} invoice=${invoiceId} amount_received=${received} - NOT marked paid`);
    await raisePaymentAttention(alert, logger, { invoiceId, paymentIntentId: paymentIntent.id, reason: 'amount_mismatch',
      message: `Payment ${paymentIntent.id} has an invalid amount for an invoice - NOT marked paid; review/refund.`,
      logLine: `🚨 PAYMENT ATTENTION: amount_mismatch pi=${paymentIntent.id} invoice=${invoiceId} - refund/review needed` });
    return { outcome: 'amount_mismatch' };
  }
  const updated = await pool.query(
    `
    UPDATE invoices
    SET payment_status = 'paid',
        payment_date = CURRENT_TIMESTAMP,
        stripe_payment_intent_id = $2,
        stripe_charge_id = $3,
        payment_method = $4,
        stripe_payment_method_id = $5,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = $1
      AND payment_status NOT IN ('paid', 'comped')
      AND ROUND(total_amount * 100)::bigint = $6::bigint
    RETURNING id
    `,
    [
      invoiceId,
      paymentIntent.id,
      paymentIntent.latest_charge,
      paymentIntent.payment_method_types?.[0] || 'card',
      paymentIntent.payment_method,
      received,
    ]
  );
  if (updated.rows.length === 0) {
    const cur = await pool.query('SELECT payment_status, total_amount, invoice_number, stripe_payment_intent_id FROM invoices WHERE id = $1', [invoiceId]);
    const row = cur.rows[0];
    if (!row) return { outcome: 'no_invoice' };
    if (row.payment_status === 'paid') {
      // Same PI redelivered: silent no-op. A DIFFERENT PI means the customer was charged twice.
      if (row.stripe_payment_intent_id !== paymentIntent.id) {
        await raisePaymentAttention(alert, logger, { invoiceId, invoiceNumber: row.invoice_number, paymentIntentId: paymentIntent.id, reason: 'duplicate_payment',
          message: `Invoice ${row.invoice_number} was paid twice (extra payment ${paymentIntent.id}) - refund needed.`,
          logLine: `🚨 DUPLICATE PAYMENT: pi=${paymentIntent.id} invoice=${invoiceId} (already paid by pi=${row.stripe_payment_intent_id}) — refund needed` });
        return { outcome: 'duplicate_payment' };
      }
      return { outcome: 'already_paid' };
    }
    if (row.payment_status === 'comped') return { outcome: 'not_payable' };
    logger.warn(`🚨 PAY-LINK AMOUNT MISMATCH: pi=${paymentIntent.id} invoice=${invoiceId} received=${received} expected=${Math.round(Number(row.total_amount) * 100)} - NOT marked paid`);
    await raisePaymentAttention(alert, logger, { invoiceId, invoiceNumber: row.invoice_number, paymentIntentId: paymentIntent.id, reason: 'amount_mismatch',
      message: `Invoice ${row.invoice_number}: payment ${paymentIntent.id} amount differs from the invoice total - NOT marked paid; review/refund.`,
      logLine: `🚨 PAYMENT ATTENTION: amount_mismatch pi=${paymentIntent.id} invoice=${invoiceId} - refund/review needed` });
    return { outcome: 'amount_mismatch' };
  }
  logger.info(`✅ Pay-link payment recorded: pi=${paymentIntent.id} invoice=${invoiceId}`);
  const details = await pool.query(
    `
    SELECT i.*, b.business_name, u.id as user_id
    FROM invoices i
    JOIN businesses b ON i.business_id = b.id
    LEFT JOIN users u ON b.id = u.business_id
    WHERE i.id = $1
    LIMIT 1
    `,
    [invoiceId]
  );
  if (details.rows.length > 0) await notify(details.rows[0]);
  return { outcome: 'marked_paid' };
}

/**
 * payment_intent.succeeded handling. Portal payments (PI id stored on the invoice) keep the original
 * behavior; pay-link payments (metadata.source === 'pay_link', or a PI matching no invoice but carrying
 * metadata.invoiceId) go through the amount-checked, idempotent path above.
 */
export async function processPaymentIntentSucceeded(paymentIntent, { pool, notify = notifyInvoicePaid, logger = console, alert = notifyPaymentAttention } = {}) {
  if (paymentIntent.metadata?.source === 'pay_link') {
    return markPaidFromMetadata(paymentIntent, { pool, notify, logger, alert });
  }

  // Update invoice as paid
  const legacy = await pool.query(
    `
    UPDATE invoices
    SET
      payment_status = 'paid',
      payment_date = CURRENT_TIMESTAMP,
      stripe_charge_id = $1,
      payment_method = $2,
      stripe_payment_method_id = $3,
      updated_at = CURRENT_TIMESTAMP
    WHERE stripe_payment_intent_id = $4
    `,
    [
      paymentIntent.latest_charge,
      paymentIntent.payment_method_types?.[0] || 'card',
      paymentIntent.payment_method,
      paymentIntent.id,
    ]
  );

  console.log(`✅ Updated invoice for payment intent: ${paymentIntent.id}`);

  // Get invoice details for notifications
  const invoiceDetails = await pool.query(
    `
    SELECT i.*, b.business_name, u.id as user_id
    FROM invoices i
    JOIN businesses b ON i.business_id = b.id
    JOIN users u ON b.id = u.business_id
    WHERE i.stripe_payment_intent_id = $1
    `,
    [paymentIntent.id]
  );

  if (invoiceDetails.rows.length > 0) {
    await notify(invoiceDetails.rows[0]);
    return { outcome: 'portal_paid' };
  }
  if ((legacy.rowCount ?? 0) === 0 && paymentIntent.metadata?.invoiceId) {
    return markPaidFromMetadata(paymentIntent, { pool, notify, logger, alert });
  }
  return { outcome: 'no_invoice' };
}

const REFERRAL_PAID_OUTCOMES = new Set(['marked_paid', 'portal_paid', 'already_paid']);

/**
 * Referral qualification after a payment_intent.succeeded was processed. NEVER throws:
 * payment processing must not depend on referral code (errors are logged only).
 * Idempotent in the service, so replays and retries are harmless.
 */
export async function qualifyReferralAfterPayment(paymentIntent, outcome, { pool, logger = console, qualify = qualifyReferralOnInvoicePaid, getPm = getPaymentMethod } = {}) {
  try {
    const code = typeof outcome === 'string' ? outcome : outcome?.outcome;
    if (!REFERRAL_PAID_OUTCOMES.has(code)) return null;
    const q = (sql, params) => pool.query(sql, params);
    let invoiceId = paymentIntent.metadata?.invoiceId;
    if (typeof invoiceId !== 'string' || !UUID_RE.test(invoiceId)) {
      const found = await q('SELECT id FROM invoices WHERE stripe_payment_intent_id = $1 LIMIT 1', [paymentIntent.id]);
      invoiceId = found.rows?.[0]?.id;
    }
    if (!invoiceId) return null;
    return await qualify(q, invoiceId, { getPaymentMethod: getPm });
  } catch (err) {
    logger.error(`Referral qualification failed for pi=${paymentIntent?.id} (payment unaffected):`, err?.message || err);
    return null;
  }
}

/**
 * charge.refunded / charge.dispute.created: void or flag the referral reward tied to the
 * invoice. Resolves the invoice via the charge id or payment intent id; unknown invoice is a
 * 200 no-op. Idempotent (the service ignores already-closed referrals). Throws on DB error so
 * Stripe retries the delivery.
 */
export async function processChargeReversal(obj, { pool, event, reason, voidFn = voidRewardsForInvoice } = {}) {
  const chargeId = typeof obj?.object === 'string' && obj.object === 'charge' ? obj.id : (typeof obj?.charge === 'string' ? obj.charge : null);
  const piId = typeof obj?.payment_intent === 'string' ? obj.payment_intent : null;
  if (!chargeId && !piId) return { outcome: 'no_reference' };
  const q = (sql, params) => pool.query(sql, params);
  const found = await q(
    'SELECT id FROM invoices WHERE stripe_charge_id = $1 OR stripe_payment_intent_id = $2 LIMIT 1',
    [chargeId, piId]
  );
  const invoiceId = found.rows?.[0]?.id;
  if (!invoiceId) return { outcome: 'no_invoice' };
  const result = await voidFn(q, { invoiceId, reason, event });
  return { outcome: 'processed', result };
}

/**
 * Stripe webhook endpoint
 * POST /api/client/payments/webhook
 *
 * IMPORTANT: This route should NOT have authentication middleware
 * as Stripe sends the webhook directly
 */
export const webhookRouter = express.Router();

webhookRouter.post(
  '/webhook',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    const pool = await getPool();
    const signature = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    try {
      // Verify webhook signature
      const event = constructWebhookEvent(
        req.body,
        signature,
        webhookSecret
      );

      console.log(`🔔 Received Stripe webhook event: ${event.type}`);

      // Handle the event
      switch (event.type) {
        case 'payment_intent.succeeded': {
          const paymentIntent = event.data.object;
          console.log(`✅ Payment succeeded: ${paymentIntent.id}`);
          const processed = await processPaymentIntentSucceeded(paymentIntent, { pool });
          await qualifyReferralAfterPayment(paymentIntent, processed, { pool });
          break;
        }

        case 'charge.refunded': {
          const charge = event.data.object;
          // Only a full refund voids the reward; partial refunds leave it alone.
          if (charge.refunded === true) {
            await processChargeReversal(charge, { pool, event: 'reward_voided_refund', reason: 'qualifying invoice refunded' });
          }
          break;
        }

        case 'charge.dispute.created': {
          await processChargeReversal(event.data.object, { pool, event: 'reward_voided_dispute', reason: 'qualifying invoice disputed' });
          break;
        }

        case 'payment_intent.payment_failed': {
          const paymentIntent = event.data.object;
          console.log(`❌ Payment failed: ${paymentIntent.id}`);

          // Update invoice as failed
          await pool.query(
            `
            UPDATE invoices
            SET
              payment_status = 'failed',
              updated_at = CURRENT_TIMESTAMP
            WHERE stripe_payment_intent_id = $1
            `,
            [paymentIntent.id]
          );
          break;
        }

        case 'payment_intent.canceled': {
          const paymentIntent = event.data.object;
          console.log(`⚠️ Payment canceled: ${paymentIntent.id}`);

          // Update invoice back to due (user can retry payment)
          await pool.query(
            `
            UPDATE invoices
            SET
              payment_status = 'due',
              updated_at = CURRENT_TIMESTAMP
            WHERE stripe_payment_intent_id = $1
            `,
            [paymentIntent.id]
          );
          break;
        }

        default:
          console.log(`ℹ️ Unhandled event type: ${event.type}`);
      }

      res.json({ received: true });
    } catch (error) {
      console.error('❌ Webhook error:', error);
      res.status(400).json({
        success: false,
        error: 'Webhook error',
        message: error.message,
      });
    }
  }
);

export default router;
