# Decision log

Newest first. Claude makes product and priority decisions and records them here; the owner is kept informed,
not asked, except for money, client-facing policy and business risk. Each entry: what was decided, why, what was
rejected, and what was NOT verified.

## 2026-12-13: referral program found already live; hardened (v1.131.3)

- **Finding:** the referral program shipped as v1.117.0 and is ENABLED in production (14-day hold, max 3 rewards). My notes said "not started"; the plan file's "PLAN ONLY" status was stale. No codes generated and no referrals yet, so no money has moved.
- **Owner authority (2026-12-13):** build/release it provided risks are considered adversarially and accounted for; report only.
- **Hardened and released (v1.131.3, no migration):** override-qualified invoices must exceed $1.00; rewards claimed but never attached to an invoice (crash window) are released or attached after 10 minutes, with no double-spend path (released only when no invoice exists); codes of deactivated/deleted referrers are treated as unknown (signup never blocked); inactive referrer or referrer newer than the referred person goes to staff review. DB-backed race test (two real connections, 25 rounds, exactly one winner), migrations applied twice, 12 mutation checks. 177 related tests pass; the new payments tests no longer need a local .env.
- **Known gaps, accepted for now, with reasons:** (1) a refund that arrives BEFORE qualification does not block a later grant; Stripe would need to deliver events out of order within seconds, a 14-day hold applies, and staff review exists. (2) Partial refunds and later-won disputes are not handled automatically (full refund and dispute-created void the reward). (3) A consumed reward on a refunded invoice is flagged for review, not clawed back, by design. (4) A deactivated referrer's already-granted rewards remain usable. (5) The Stripe webhook subscription: CONFIRMED by the owner's screenshot 2026-12-13 (endpoint /api/client/payments/webhook listens to charge.dispute.created, charge.refunded, payment_intent.canceled/.payment_failed/.processing/.succeeded). Gap closed. Not verified: lifecycle.js end to end against a real database; behavior on the real production schema (tests use a hand-written baseline). Pre-existing failing test on main: agents.updateRules "enforcement on update_packages creation" (unrelated; to investigate).

## 2026-12-13: 375px visual checks done on a local test copy; one layout bug fixed (v1.131.2)

- **Done:** the Service & Process Monitoring card (both restart switches, the Restart confirm dialog, switch-off state) and the Maintenance window card with its schedule form were captured at a true 375px viewport on a throwaway local copy (schema from production, no client data; kept for reuse). No horizontal scroll anywhere. The schedule form and both switches look right.
- **Found and fixed:** a stopped service with a long explanation plus the Restart button squeezed its name column to one character wide (row about 760px tall). One class change; the row is now 130px. Desktop layout unchanged. Not checked: light theme, Spanish text.
- **Noted, not changed (follow-up, low priority):** the card's "Failed/Stopped" counter counts only services the agent marks critical, so it shows 0 while services are stopped. Recommended later: "Failed/Stopped: 2 (0 critical)". Left alone because the card is also shown to clients (translated labels) and the number's meaning is a product choice.

## 2026-12-13: answers to the four owed plan questions (nothing built yet, all reversible)

Principle: least privilege and the smallest thing that serves a real customer today.

**Remote control + RDP (docs/PRPs/remote-control-capability.md)**
1. Phase 1 (capability badge and pre-session warning) is enough for now. Phase 2 waits until a customer actually needs unattended access to a Wayland machine.
2. Staff-guided setup (the customer follows steps) is acceptable; an agent-driven, customer-approved setup comes later.
3. RDP over Tailscale is the standard unattended answer where Tailscale is installed. For machines without it, Cloudflare Access is the likely later option; not built now.
4. Macs stay on the native macOS path; they do not join MeshCentral (one fewer agent per Mac, nothing to maintain).

**Reassign / convert tool (docs/PRPs/reassign-convert-tool.md)**
1. Converting to an individual changes the DISPLAY name only; the stored `business_name` is left alone so invoices and payment records keep matching. Rejected: rewriting the business row.
2. A user move may bring that user's old devices along, offered in the preview and OFF by default (explicit opt-in).
3. No email to the affected client when their account is moved (the default).

**MCP server (docs/PRPs/mcp-server.md)**
1. First consumer: Claude only (desktop/web connector). Other MCP clients later.
2. v1 is staff-only; the client-scoped variant is not built early (tenant-isolation risk without a real need).
3. The plan's tool list order stands as the ranking until real use shows what is asked most.
4. `overdue_invoices` and contact details are exposed to manager and executive only, not technicians (decided through the RBAC keys, so it stays adjustable).

**Referral program (docs/PRPs/referral-program.md):** the owner confirmed the parameters on 2026-12-06 (14-day hold, stack up to 3, reward at the live first-engagement price, 365-day expiry). The only open item is the customer-facing terms wording, which the owner approves before the feature is enabled. Build order after the items above; it touches invoices, so release needs the owner's OK.

## 2026-12-13: scheduler repair released (v1.131.1); slice C dropped as a separate feature

- **Finding:** running an automation policy (scheduled or "run now") has failed to create its command since 2026-04-26 because the insert used a column name that does not exist (`requires_approval`; the real one is `approval_required`) and a history table layout that does not match production. Security actions had the same wrong column name. Nothing was failing visibly today because the only assigned policy pointed at a long-deleted test Mac.
- **Decided:** release the held fix. A scheduled run is attributed to the policy's creator; a policy with no creator queues nothing and says why (the six seeded policies have no creator, so they fail loudly if someone assigns them, instead of silently). Also decided: the scheduler never targets deleted or inactive devices (a business-level assignment would otherwise have queued scripts for devices you had deleted).
- **Verified:** 9 database-backed tests on a throwaway Postgres. On the original code the original 5 all fail; on the fix all pass; each new device filter is mutation-checked. **Not verified:** a real scheduled run on a live device (no live device has a policy assigned, and I did not create one).
- **Decided: slice C ("what we did" feed) is NOT built as its own feature.** A monthly client health report already exists (opt-in per business, with delivery), and the data a "what we did" section needs does not exist yet (automatic restart is dormant). Rejected: a second client-facing report. Instead, when real automatic-restart and patch records exist, add a short "what RTS did for you" section to the existing monthly report.
- **Needs the owner (host configuration):** proving the host maintenance window means editing the agent config on the production host. Recommended: do a dry run only (no package changes), then schedule the first real window for a Saturday early morning. Not done; asking is required for host configuration.

## 2026-12-13: working order (priorities)

Ranking rule: trust and reliability first (silent failures), then revenue protection, then client-visible value, then new products.

1. **Scheduled policy runs are broken** (since 2026-04-26 they fail to create their command; fix is held on tag `archive/scheduler-fix-held`). Silent failure of a shipped feature outranks new features. Finish it, test it, release it.
2. **Prove the host maintenance window on the production host** with a dry run only (no package changes), then plan the first real window for a Saturday early morning. Built and released but never exercised on the real host.
3. **Slice C (plain-English "what we did" feed)**, scoped against the existing monthly client health report so nothing is duplicated.
4. **Decide the four owed plans** (remote control, reassign/convert, MCP server, referral program) with documented defaults; build only after 1 to 3.

Deferred, with reasons: ARM Linux rpm/arch and 32-bit ARM packages (no ARM devices in the fleet; no build host); running Windows-tagged agent tests on Windows (no safe way to execute code in the test VM beyond what the dashboard already allows); 375px visual check of the new switches (they reuse the manual switch's classes; will do with the local test copy when convenient); sanitizing the host DR backup script (lives only on the host, not tracked).

## 2026-12-13: standing release authority

Owner granted: commit, push, tag and deploy routine releases without asking when all tests pass, the diff has been reviewed by Claude, and the behavior is off by default or low-risk; database backup first. Still asked first: billing/payments, logins and permissions model, deleting data, production host configuration, enabling a feature on a real client device.

## 2026-12-13: automatic service restart (slice B), server decides, with a flap guard

- **Decided:** a 60 s server sweep decides, not the agent. Reason: no new agent-to-server config channel, the switch takes effect at once, the budget lives in the database, and every attempt goes through the audited command pipeline. Rejected: agent-side loop (more code, needs an agent release and a state file, helps only when the server is down).
- **Decided:** a service qualifies if the agent marks it critical and it is down, OR it is stopped and set to auto-start. Reason: the agent only marks crashed Linux units critical, so a cleanly stopped Windows service never qualified. Demand-start services (BITS, Windows Update) stay excluded.
- **Decided:** at most 2 successful automatic restarts per service per 24 h, then one critical alert and a pause. Reason: observed on a real device that BITS stops itself about 6 minutes after a restart; without a cap it would be restarted hourly forever.
- **Verified:** on a real Windows test machine the automatic restart worked end to end (down 5 min, one restart, running again, audit rows, alert resolved). **Not verified:** the failure path and the flap guard on a real device (test fakes only).
- Both switches are off on every device; they were turned off again on the test machine after the test.

## 2026-12-13: success alerts are audit rows, not alerts

The alert pipeline never stores `info` alerts, so a success alert would have vanished silently. Decided: success is an audit row `service_auto_restart.outcome` and resolves the "restarting" warning; failures raise a critical alert.
