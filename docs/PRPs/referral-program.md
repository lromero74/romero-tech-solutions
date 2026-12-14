# PRP: Client Referral Program

Status: BUILT and LIVE (v1.117.0, enabled; hardened v1.131.3; see docs/DECISIONS.md). Everything below is the original plan; migration numbers are 089-091 as shipped. Author: Claude, 2026-12-06. Owner decision still needed on the items in "Decisions to confirm".

## Context & Goal

RTS has its first paying customer. Goal: let customers grow the business. Every client user gets a personal reference code. When a NEW user signs up with that code and PAYS for service, the code owner's NEXT billable hour is charged at the discount rate (today $50 = `system_settings.first_engagement_offer.firstHourPrice`, verified 2026-12-06: `{"enabled": true, "firstHourPrice": 50, "laterHoursAtBaseRate": true}`).

- Beneficiaries: clients (referrers get a price reduction), the owner (acquisition). Staff get an admin review/audit screen.
- No cash, no payout: the reward is a one-time price credit on a future invoice. (Keeps it out of payout/1099 territory; wording of terms is Louis's call.)
- Both flows: `/clogin` dashboard (card must work at 375px) and the signup page (`src/components/SimplifiedClientRegistration.tsx`) which must accept a code, also via `?ref=CODE`.
- Note: the referred user already gets the $50 first hour automatically (first-engagement offer), so they need no extra incentive. Do not add one without a decision.

## Verified facts about the current system (do not re-derive)

- Pricing engine: `backend/services/engagementPricing.js`. `computeRequestPricing(queryFn, serviceRequestId, {taxRate, deps})` (~line 592) loads base rate, `isFirstEngagement`, offer, tiers, time entries, and the per-request `service_requests.pricing_override` (jsonb, with `pricing_override_history`), then calls the pure `computeEngagementCost({... override})`. `normalizeStoredOverride` keeps extra keys (`{...raw}`), so a `source`/`rewardId` marker survives. An override with `firstHourPrice` makes the first 60 min a flat line at that price; later hours are billed at base/tier unless `laterHourRate` set.
- Invoice creation: `backend/routes/admin/serviceRequests/lifecycle.js` ~line 1310 (`INSERT INTO invoices`), on ticket close; snapshot of the override is stored in `invoices.actual_hours_breakdown.override`. Tests in `close.test.js`.
- Cost estimates shown to clients: `backend/routes/client/scheduler.js` (~149, ~206), `backend/routes/client/serviceRequests.js` (~492), `backend/routes/public.js`.
- Payments: Stripe webhook `webhookRouter.post('/webhook')` in `backend/routes/client/payments.js` (~line 640). Handles ONLY `payment_intent.succeeded` (-> exported `processPaymentIntentSucceeded(pi, {pool})`, unit-tested in `paymentsWebhook.test.js`), `payment_intent.payment_failed`, `payment_intent.canceled`. There is NO refund or dispute handling today.
- Signup: `POST /api/auth/register-client` in `backend/routes/emailVerification.js` (~line 128; creates business + user in one transaction). `users` has no referral column. 7 users, 1 paid invoice in prod (2026-12-06).
- `invoices`: `id, service_request_id, business_id, total_amount, payment_status ('due'|'paid'|'failed'...), payment_date, stripe_payment_intent_id, stripe_charge_id, stripe_customer_id, stripe_payment_method_id`.
- Latest migration is `088_client_translations_2.sql`; next is `089`. Migration style (idempotent, comment block, companion code refs): see 087/088.
- Permissions: `<verb>.<resource>.enable`; seed via SQL into `permissions` then `role_permissions` (executive must be granted explicitly for backend checks). Example: `074_add_remote_control_sessions.sql`.

## Design

### Data model (migration `089_referral_program.sql`, idempotent, with rollback block in the header comment)

1. `users.referral_code varchar(8) UNIQUE` + backfill for existing users. Alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (no 0/O/1/I), generated with `crypto.randomInt`, retry on unique violation. Generated lazily on first `GET /me` and at registration, so no hot-path dependency. Owner of a code = the USER (person), not the business.
2. `referrals`: `id, referrer_user_id, referred_user_id UNIQUE (a user can be referred once), referred_business_id, code_used, status ('pending','paid_pending_hold','qualified','needs_review','rejected','reversed'), reject_reason, signup_ip_hash, signup_email_norm, created_at, qualified_at, qualifying_invoice_id, qualifying_payment_intent_id`. `CHECK (referrer_user_id <> referred_user_id)`. FKs to `users`/`businesses`/`invoices`.
3. `referral_rewards`: `id, referral_id UNIQUE (ONE reward per referral => idempotent grant), referrer_user_id, status ('pending','available','consumed','void','expired'), eligible_at, expires_at, consumed_at, consumed_invoice_id, consumed_service_request_id, void_reason, created_at`.
4. `referral_audit` (append-only): `id, referral_id, reward_id, event, actor_type ('system'|'employee'|'client'), actor_id, details jsonb, created_at`. Every state change writes a row. Nothing is ever deleted.
5. `system_settings` key `referral_program` (jsonb): `{enabled:false, holdDays:14, rewardExpiryDays:365, maxAvailableRewardsPerReferrer:3, maxLifetimeRewardsPerReferrer:null}`. Read/validate with the same pattern as `getFirstEngagementOffer`/`normalizeOffer` (invalid => disabled + warn). Ships `enabled:false`.

No cron needed: `pending` rewards become `available` lazily when `eligible_at <= now()` and the referral is not reversed (computed in the query), so there is no scheduler to build or monitor.

### Trigger and abuse rules

- Reward is created only when the REFERRED user's business has its FIRST invoice with `payment_status='paid'`, the qualifying amount met, where qualifying = `subtotal > 0` (pre-tax) AND EITHER `subtotal >= first_engagement_offer.firstHourPrice` (read live; no separate minimum setting) OR the invoice carries a staff pricing override (`actual_hours_breakdown.override.applied = true`), so a manually negotiated/overridden first invoice STILL rewards the referrer (Louis 2026-12-06). A $0/comped invoice never qualifies. When qualification is via the override branch, record `qualified_via:'override'` in the audit row and show it in the admin review list, since staff can set override prices (see Known gaps), hooked from `processPaymentIntentSucceeded` AFTER the invoice is marked paid (same transaction/idempotency as that function; re-delivered webhooks must not create a second reward: guard by `referral_rewards.referral_id UNIQUE` + `INSERT ... ON CONFLICT DO NOTHING`).
- Reward starts `pending` with `eligible_at = paid_at + holdDays` (refund/chargeback window).
- New webhook cases, added next to the existing ones: `charge.refunded` and `charge.dispute.created` (and `charge.dispute.funds_withdrawn` optional) look up the invoice by `stripe_charge_id`/payment intent and: void a `pending`/`available` reward; if already `consumed`, DO NOT rebill the referrer, write an audit row and flag the referral `needs_review` for staff. **Manual prerequisite (not verifiable from code): add those events to the Stripe webhook endpoint in the Stripe dashboard.** Until then refunds would be invisible, so keep `holdDays` and the staff review queue.
- Self/fraud checks at signup (recorded, not blocking signup) and again at qualification (set `needs_review` instead of granting): same normalized email (lowercase, strip `+tag`, strip dots for gmail/googlemail), same phone, same business, same signup IP within 24h (store only a salted hash), referred payment card fingerprint equal to any card previously used by the referrer (fetch `pm.card.fingerprint` from Stripe at qualification; skip the check if the fetch fails but then mark `needs_review`). `needs_review` rewards are granted only by an employee with `manage.referrals.enable`.
- Caps: at most `maxAvailableRewardsPerReferrer` (3) rewards `pending|available` at once; NO lifetime cap (`maxLifetimeRewardsPerReferrer: null` = unlimited, Louis 2026-12-06). Over-cap qualifications are recorded as `qualified` with no reward and an audit row. Because there is no lifetime cap, the fraud checks and the `needs_review` queue are the only brake: keep them.
- Code lookup is an enumeration target: public validate endpoint returns only `{valid: boolean}`, same latency for hit/miss, rate-limited with the existing limiters in `backend/middleware`. Never return the owner's name/email.

### Applying the reward (single authoritative implementation, no drift)

Add to `engagementPricing.js` (the ONE pricing implementation):
- `async getAvailableReferralReward(queryFn, userId)` -> earliest-expiring `available` reward or null (respects `expires_at`, `eligible_at`, program `enabled`).
- In `computeRequestPricing`: if there is NO staff override, `first === false` (when `first` is true the $50 offer already applies; the reward must NOT be consumed or stack), the offer is enabled or a reward price is resolvable, and the client has an available reward -> use `override = {firstHourPrice: offer.firstHourPrice, laterHourRate: null, reason: 'Referral reward', source: 'referral', rewardId}`. Price follows the live offer setting (so it is "$50 today"). If the offer is disabled the reward does not apply and stays available (decision below).
- Staff overrides win; a reward is never consumed by a request that has a staff override.
- Consumption happens ONLY at invoice creation in `lifecycle.js`. VERIFIED 2026-12-06: that close handler does NOT use a DB transaction (plain `pool.query` autocommit calls, invoice INSERT ~line 1310), so use CLAIM -> INSERT -> COMMIT-or-RELEASE: (1) if `pricing.override.source==='referral'`, atomically claim: `UPDATE referral_rewards SET status='consumed', consumed_at=now(), consumed_service_request_id=$sr WHERE id=$rid AND status IN ('pending','available') AND <eligible> RETURNING id` and the row count MUST be 1; if 0 (raced), recompute pricing with referral disabled (`deps.skipReferral`) so the invoice has no discount; (2) INSERT the invoice; (3) on success set `consumed_invoice_id`, write the audit row; (4) if the INSERT (or anything before the response) throws, run a compensating `UPDATE ... SET status='available', consumed_at=NULL, consumed_service_request_id=NULL` and rethrow. A reward is never left consumed without an invoice.
- Estimates (scheduler/serviceRequests/public) call the same helper read-only and label the line "Referral reward applies to your next invoice" (no consumption). If a client has several open requests, only the first invoice closed receives it; the label says "next invoice", so no promise is made per request.
- Client-facing APIs must not expose staff `reason`/`setByName` (existing rule for overrides); the referral label is fixed text via translation key.

### API

- `GET /api/client/referrals/me` (`authenticateClient`): `{code, shareUrl, stats:{signedUp, paid, rewardsAvailable, rewardsUsed}, rewards:[{status, eligibleAt, expiresAt}]}`. Scope strictly by `req.user.id`. Referred people appear only as counts / "J. (signed up)" initials, never email/phone/business.
- `POST /api/public/referrals/validate` `{code}` -> `{valid}` (rate-limited, no auth). Validate with `^[A-HJ-NP-Z2-9]{8}$` after upper-casing; parameterized SQL only.
- `register-client`: accept optional `referralCode`; invalid/unknown code never blocks signup (soft message only); insert the `referrals` row inside the existing registration transaction.
- Admin (`authMiddleware` + `requirePermission`): `GET /api/admin/referrals` (`view.referrals.enable`), `POST /api/admin/referrals/:id/approve|reject` and `POST /api/admin/referrals/rewards/:id/void` (`manage.referrals.enable`, reason required 3-500 chars, audited), `GET/PUT /api/admin/referrals/settings` (`manage.referrals.enable`, strict validation like `validateFirstEngagementOfferInput`).

### Permissions

New keys `view.referrals.enable`, `manage.referrals.enable`. Grant both to executive (explicit `role_permissions` rows), `view` to admin; others case by case. No role checks in code.

### Frontend

- `SimplifiedClientRegistration.tsx`: optional "Referral code" field, pre-filled from `?ref=`; uppercase/trim client-side; never trust it server-side.
- New client component `src/components/client/ReferralCard.tsx` mounted in `ClientSettings.tsx` (or the dashboard overview): code with copy button, share link, stats, reward list, terms text. 375px layout (stacked, `break-all` on code, 44px tap targets), dark-mode classes consistent with the v1.116.x theming pass.
- Estimate/invoice views: show the "Referral reward" line (`EngagementEstimateSummary.tsx`, `InvoicesList.tsx`/invoice detail).
- Admin: `src/components/admin/AdminReferrals.tsx` (list, filter `needs_review`, approve/reject/void, settings), registered in `AdminViewRouter.tsx`, gated by `usePermission`.
- All new `/clogin` strings as translation keys in migration `090_referral_translations.sql` (en + es, same idempotent DO-block pattern as 087/088); Spanish flagged for native review. Use the existing client `t(key, fallback)`.
- Every form input is sanitized/validated (global rule: protect forms against injection); the admin void/reject reason is length-limited and rendered as text, never HTML.

## Files

Create: `backend/migrations/089_referral_program.sql`, `backend/migrations/090_referral_translations.sql`, `backend/services/referralService.js`, `backend/routes/client/referrals.js`, `backend/routes/admin/referrals.js`, `backend/routes/publicReferrals.js` (or add to `public.js`), `src/components/client/ReferralCard.tsx`, `src/components/admin/AdminReferrals.tsx`, `src/services/referralService.ts`, tests listed below.
Modify: `backend/services/engagementPricing.js`, `backend/routes/admin/serviceRequests/lifecycle.js`, `backend/routes/client/payments.js`, `backend/routes/emailVerification.js`, `backend/routes/client/scheduler.js`, `backend/routes/client/serviceRequests.js`, `backend/routes/public.js`, `backend/server.js` (mount), `src/components/SimplifiedClientRegistration.tsx`, `src/components/client/ClientSettings.tsx`, `src/components/client/EngagementEstimateSummary.tsx`, `src/components/admin/shared/AdminViewRouter.tsx`, the three version files. Dependency direction: services standalone, routes depend on services. `engagementPricing.js` stays pure + injected `queryFn`; `referralService.js` must not import routes.

## Tests (write failing first; zero warnings)

Backend, `node --test`, injected `queryFn`/`pool` like `paymentsWebhook.test.js`:
- Code generation: alphabet, length, uniqueness retry, regex validation rejects `'; DROP`, lowercase, unicode, 9 chars.
- Qualification: first paid invoice grants exactly one reward; a replayed `payment_intent.succeeded` grants none; invoice with subtotal below the live offer price grants none UNLESS it carries a staff override (then it qualifies, audited as `qualified_via:'override'`); $0 subtotal never qualifies; second invoice grants none; self-referral/same-card/same-email-norm -> `needs_review` and no reward; caps enforced.
- Refund/dispute: voids pending/available; consumed -> audit + `needs_review`, no rebill.
- Pricing: reward applies only when not first engagement, no staff override; first engagement is NOT consumed; price follows the live offer; offer disabled -> not applied; estimate path read-only; two open requests only the first close consumes; race (UPDATE rowcount 0) recomputes without discount; DST fixed-UTC-instant case unchanged (use the CLAUDE.md instants).
- Tenant isolation: `/me` only returns the caller's data; admin endpoints 403 without permission; client cannot void.
- Public validate: same shape for hit/miss; rate limiter wired (see `mounts.test.js` pattern).
- Frontend `npx jest`: ReferralCard renders at 375px-width class set, copy works, no email/phone of referred shown; registration prefill from `?ref=`; translation-key guard test already in repo must stay green.

## Validation gates

```bash
npx tsc --noEmit
cd backend && node --test <changed test files> 2>&1 | grep -E '^# (tests|pass|fail)'   # 0 fail, 0 warnings
npx jest <changed test files>
npm run build
node --check backend/<each modified>.js
scripts/table --sql "\d referrals"   # schema verified before writing queries (via prod read-only if local DB unreachable)
# manual: signup with ?ref= -> pay a test invoice -> reward pending -> (set eligible_at in a test DB) -> next ticket close bills first hour at offer price, once; desktop + 375px
```
Real-money check: ONE live Stripe payment test only with Louis's go-ahead (pinned; see memory).

## Rollout and rollback

1. Ship migration + code with `enabled:false` (dark). Backfill codes. Verify nothing changes for existing invoices (pricing path unchanged when program disabled: add a regression test).
2. Add the refund/dispute events to the Stripe webhook endpoint (Louis, dashboard), then enable.
3. Rollback: set `referral_program.enabled=false` (instant, no deploy). Never revert a tagged release; fix forward. Schema rollback (only if abandoning): `DROP TABLE referral_audit, referral_rewards, referrals; ALTER TABLE users DROP COLUMN referral_code; DELETE FROM system_settings WHERE setting_key='referral_program';` after a `pg_dump` backup per CLAUDE.md. Consumed rewards are already reflected in issued invoices; do not alter invoices.
4. Version bump all three files per CLAUDE.md; tag `vX.Y.Z`; deploy with `scripts/deploy-fedora.sh`.

## Decisions (confirmed by Louis 2026-12-06 unless marked OPEN)

1. Hold before a reward is usable: 14 days. CONFIRMED.
2. Stackable: up to 3 pending/available at once; NO lifetime cap. CONFIRMED (changed from 12 lifetime).
3. Minimum qualifying payment = the live first-engagement offer price ($50 today), compared on the pre-tax subtotal and > $0; no separate setting (Louis 2026-12-06, replacing the $25 default). EXCEPTION confirmed: an invoice with a manual staff pricing override still qualifies the referrer (as long as it is paid and > $0). Reward expires 365 days after grant. CONFIRMED.
4. Reward price follows the live first-engagement offer price ($50 today); if the offer is disabled the reward does not apply and waits. CONFIRMED.
5. Referred user gets nothing extra beyond the existing $50 first hour. CONFIRMED.
6. Terms wording shown to customers (one reward per paying referral; may be voided for abuse; no cash value). OPEN: draft in the build, Louis approves before enabling.
7. Code belongs to the person, not the business. Not asked; proceeding with the default.

## Known gaps / honesty notes

- Override branch trust: because a manually overridden first invoice qualifies, a staff member could set a tiny override price on a friend's account to earn a reward for a referrer. Mitigations in the plan: pricing overrides already require a reason and are audited (and may need the approval path in [[project-override-approval-path]]), qualification via override is flagged `qualified_via:'override'` in the audit and the admin list, and `subtotal > 0` blocks free ones. Consider a small floor (e.g. > $1) if this is ever abused.

- Invoice-close insertion point was read and confirmed 2026-12-06 (no transaction; see Consumption above); `close.test.js` shows the pool mock pattern to follow.
- Whether the live Stripe webhook endpoint already subscribes to `charge.refunded`/`charge.dispute.created` is unknown (dashboard-only); the plan does not depend on it, but fraud/refund protection is weaker until it is set.
- The card-fingerprint check needs a Stripe API call; its failure mode (mark `needs_review`) is chosen deliberately, not tested here.
- Spanish copy needs native review, as with 087/088.

## Confidence: 7/10

Context, file map and rules are verified against the code; the remaining risk is the unconfirmed decisions above and the exact transaction boundary in invoice close.
