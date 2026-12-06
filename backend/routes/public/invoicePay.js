// PUBLIC (unauthenticated) one-invoice pay link endpoints. The path token is a capability:
//   GET  /api/public/pay/:token           -> client-safe invoice summary
//   POST /api/public/pay/:token/checkout  -> Stripe Checkout Session URL (amount read from the DB, never the request)
// Mounted in server.js behind CSRF for POST. Strict per-IP limiters. Any bad token => one generic 404.
// Logs carry only a token fingerprint (first 6 of sha256), never the token.
import express from 'express';
import { createHash } from 'node:crypto';
import { query as dbQuery } from '../../config/database.js';
import { payLinkViewLimiter, payLinkCheckoutLimiter } from '../../middleware/security.js';
import { resolvePayToken, buildPayUrl, tokenFingerprint, hashToken } from '../../services/invoicePayTokens.js';
import { stripInternalOverrideNotes } from '../client/invoices.js';
import { formatClientName, getManualEntryStarts } from '../../services/invoiceDisplay.js';
import defaultLogger from '../../utils/logger.js';

const NOT_FOUND = { success: false, message: 'This payment link is not valid or has expired.' };
const HOUR_S = 3600;

// "Billed to" for a forwardable public link: a person's name for individuals, business name (+ person) for
// businesses. Never the synthetic 'Individual: <email>' business name, nor anything containing an email.
const publicName = (v) => (typeof v === 'string' && v.trim() && !v.includes('@') && !/^individual:/i.test(v.trim()) ? v.trim() : null);
export function buildBilledTo(inv) {
  const person = publicName(formatClientName(inv.client_first_name, inv.client_last_name));
  if (inv.is_individual) return person;
  const business = publicName(inv.business_name);
  if (business && person) return `${business} (${person})`;
  return business || person;
}

/** Client-safe invoice shape: whitelist only; override reason/setBy are stripped; no emails/phones/notes. */
export function buildPublicInvoicePayload(inv, { payable, manualEntryStarts = [] }) {
  return {
    invoiceNumber: inv.invoice_number,
    issueDate: inv.issue_date,
    dueDate: inv.due_date,
    billedTo: buildBilledTo(inv),
    manualEntryStarts,
    workDescription: inv.work_description || null,
    lineItems: {
      standard: { hours: inv.standard_hours, rate: inv.standard_rate, cost: inv.standard_cost },
      premium: { hours: inv.premium_hours, rate: inv.premium_rate, cost: inv.premium_cost },
      emergency: { hours: inv.emergency_hours, rate: inv.emergency_rate, cost: inv.emergency_cost },
      waivedHours: inv.waived_hours,
      isFirstServiceRequest: inv.is_first_service_request,
      costEstimate: stripInternalOverrideNotes(inv.original_cost_estimate || null),
      actualHoursBreakdown: stripInternalOverrideNotes(inv.actual_hours_breakdown || null)
    },
    subtotal: inv.subtotal,
    taxRate: inv.tax_rate,
    taxAmount: inv.tax_amount,
    totalAmount: inv.total_amount,
    paymentStatus: inv.payment_status,
    paymentDate: inv.payment_status === 'paid' ? (inv.payment_date || null) : null,
    payable
  };
}

/**
 * Deterministic per (invoice, amount, link, hour): double clicks reuse one Session; a later hour (or a
 * changed amount / regenerated link) creates a new one. Parameters inside one bucket are identical
 * (expires_at is derived from the bucket) so Stripe never sees a mismatched idempotent replay.
 */
export function checkoutIdempotencyKey({ invoiceId, amountCents, token, now }) {
  const bucket = Math.floor(now.getTime() / 1000 / HOUR_S);
  const h = createHash('sha256').update(`${invoiceId}|${amountCents}|${hashToken(token)}|${bucket}`).digest('hex');
  return `paylink-${h.slice(0, 48)}`;
}

export function buildInvoicePayRouter({ query, createCheckoutSession, logger = defaultLogger, now = () => new Date() }) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  router.get('/:token', payLinkViewLimiter, async (req, res) => {
    const { token } = req.params;
    try {
      const r = await resolvePayToken(query, token, { now });
      if (!r) {
        logger.warn(`pay-link view: invalid token fp=${tokenFingerprint(token)}`);
        return res.status(404).json(NOT_FOUND);
      }
      logger.info(`pay-link view: fp=${tokenFingerprint(token)} invoice=${r.invoice.id}`);
      let manualEntryStarts = [];
      if (r.invoice.service_request_id) {
        try { manualEntryStarts = await getManualEntryStarts(query, r.invoice.service_request_id); }
        catch (e) { logger.warn(`pay-link view: manual-entry lookup failed fp=${tokenFingerprint(token)}: ${e.message}`); }
      }
      return res.json({ success: true, ...buildPublicInvoicePayload(r.invoice, { payable: r.payable, manualEntryStarts }) });
    } catch (error) {
      logger.error(`pay-link view failed fp=${tokenFingerprint(token)}: ${error.message}`);
      return res.status(500).json({ success: false, message: 'Something went wrong. Please try again later.' });
    }
  });

  router.post('/:token/checkout', payLinkCheckoutLimiter, async (req, res) => {
    const { token } = req.params;
    const fp = tokenFingerprint(token);
    try {
      const r = await resolvePayToken(query, token, { now });
      if (!r) {
        logger.warn(`pay-link checkout: invalid token fp=${fp}`);
        return res.status(404).json(NOT_FOUND);
      }
      if (r.alreadyPaid) return res.status(409).json({ success: false, code: 'ALREADY_PAID', message: 'This invoice has already been paid.' });
      if (!r.payable) return res.status(409).json({ success: false, code: 'NOT_PAYABLE', message: 'This invoice cannot be paid online.' });

      const inv = r.invoice;
      // Amount is ALWAYS the database total at click time; request body is never read.
      const amountCents = Math.round(Number(inv.total_amount) * 100);
      const t = now();
      const bucketStartS = Math.floor(t.getTime() / 1000 / HOUR_S) * HOUR_S;
      let session;
      try {
        session = await createCheckoutSession({
          invoiceId: inv.id,
          invoiceNumber: inv.invoice_number,
          businessId: inv.business_id,
          amountCents,
          successUrl: `${buildPayUrl(token)}?paid=1`,
          cancelUrl: buildPayUrl(token),
          idempotencyKey: checkoutIdempotencyKey({ invoiceId: inv.id, amountCents, token, now: t }),
          expiresAt: bucketStartS + 2 * HOUR_S // 1-2 h after creation (Stripe allows 30 min - 24 h)
        });
      } catch (error) {
        logger.error(`pay-link checkout: Stripe error fp=${fp} invoice=${inv.id}: ${error.type || 'error'}`);
        return res.status(502).json({ success: false, message: 'Could not start payment. Please try again later.' });
      }
      if (!session?.url) {
        logger.error(`pay-link checkout: no session url fp=${fp} invoice=${inv.id}`);
        return res.status(502).json({ success: false, message: 'Could not start payment. Please try again later.' });
      }
      logger.info(`pay-link checkout: fp=${fp} invoice=${inv.id} session=${session.id}`);
      return res.json({ success: true, url: session.url });
    } catch (error) {
      logger.error(`pay-link checkout failed fp=${fp}: ${error.message}`);
      return res.status(500).json({ success: false, message: 'Something went wrong. Please try again later.' });
    }
  });

  return router;
}

// Stripe client is created lazily so importing this module needs no STRIPE_SECRET_KEY.
export default buildInvoicePayRouter({
  query: dbQuery,
  createCheckoutSession: async (params) => (await import('../../services/stripeService.js')).createCheckoutSession(params)
});
