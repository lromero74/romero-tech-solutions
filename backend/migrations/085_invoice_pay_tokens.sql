-- Migration 085: one-invoice pay links for clients without a login password
-- Purpose: staff/closed-request emails can carry https://romerotechsolutions.com/pay/<token>, a capability link
--   that lets the holder view ONE invoice and pay it via Stripe Checkout, no account needed.
--   Only the sha256 hex of the token is stored (token_hash); the raw token is never stored or logged.
--   Minting a new link revokes earlier active links of the same invoice (one active link per invoice).
--   invoices schema is untouched (trigger prevent_invoice_data_modification only guards static columns).
-- Companion code: backend/services/invoicePayTokens.js, backend/routes/public/invoicePay.js,
--   backend/routes/client/payments.js (webhook), backend/routes/admin/invoices.js (POST /invoices/:id/pay-link),
--   backend/services/clientStatusNotifications.js (closed email).
-- Idempotent: IF NOT EXISTS.
-- Created: 2026-12-05

CREATE TABLE IF NOT EXISTS invoice_pay_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by_employee_id uuid REFERENCES employees(id),
  created_at timestamptz DEFAULT now(),
  last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_invoice_pay_tokens_invoice_id ON invoice_pay_tokens(invoice_id);
