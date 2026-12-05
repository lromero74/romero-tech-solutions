-- Migration 080: First-engagement offer setting
-- Purpose: Replace the hard-coded "first hour free" with an admin-editable offer stored in
--   system_settings. Value (jsonb): {"enabled": bool, "firstHourPrice": dollars (0 = free),
--   "laterHoursAtBaseRate": bool}. When enabled, a client's first non-cancelled engagement is
--   billed firstHourPrice for the first hour, and later hours at the flat base rate (or
--   tier-weighted when laterHoursAtBaseRate is false). Seed: first hour $50, later hours flat.
-- Companion code: backend/services/engagementPricing.js (getFirstEngagementOffer / validation),
--   backend/routes/admin/systemSettings.js (validated GET/PUT /system-settings/first_engagement_offer),
--   backend/routes/public.js (GET /pricing).
-- Idempotent: ON CONFLICT DO NOTHING; never overwrites an owner-edited value.
-- Created: 2026-12-05

INSERT INTO system_settings (setting_key, setting_value, setting_type, description, created_at, updated_at)
VALUES (
    'first_engagement_offer',
    '{"enabled": true, "firstHourPrice": 50, "laterHoursAtBaseRate": true}'::jsonb,
    'pricing',
    'First-engagement offer: price of the first hour for a new client (0 = free) and whether later hours bill at the flat base rate.',
    NOW(),
    NOW()
)
ON CONFLICT (setting_key) DO NOTHING;
