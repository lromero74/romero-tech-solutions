# PRP: RTS MCP server (ask a connected AI about clients, devices, alerts)

Status: PLANNED, not started. Requested by Louis 2026-12-06. Answer to "is it possible": yes. The backend
already has everything a read-only MCP layer needs (RBAC, tenant model, alert presentation, fleet data);
the work is an authenticated MCP endpoint, a token model, a curated tool set and safety rules.

NOTE: the MCP spec and its auth requirements move fast (OAuth 2.1 / protected-resource metadata, Streamable
HTTP transport). Re-read the current spec and the official TypeScript SDK docs before building; do not
build from memory.

## Goal and users
Primary: staff (executive/manager/technician) ask Claude (or any MCP client) questions such as "what
changed on the fleet overnight?", "which clients have a failing backup?", "why is this alert open and what
did escalation do?", "which devices are behind on patches for client X?". Later, optionally: a client-scoped
variant where a client's own AI can ask about their own business only.

## Design principles (RTS-aware)
1. **Same permissions as the web app.** A token acts as one employee; every tool checks the same
   `permissionService` keys the UI uses (`view.agents.enable`, `view.alert_history...`). No MCP-only access.
2. **Tenant isolation.** Staff tokens see all businesses their role allows; any client-scoped token is
   locked to its `business_id` in the service layer, never from tool arguments.
3. **Read-only in v1.** No write tools until the read tools have run in production for a while.
4. **Everything audited.** Each tool call logs who, which token, tool, arguments, result size to the existing
   audit service; rate limited per token.
5. **Untrusted text is data.** Alert messages, hostnames, scheduled-task command lines, ticket bodies and
   client notes can contain prompt-injection. Tool outputs return structured JSON with long free-text
   fields length-capped, marked as untrusted data; no tool takes instructions from field contents. Never
   put secrets (agent tokens, API keys, MFA codes, password hashes, Stripe/Twilio data) in any output.
6. **Reuse, do not re-implement.** Use `backend/utils/alertPresentation.js` (describeAlert), the check-result
   severity semantics (stage-1 types, auto-clear), `alertHistoryService.buildAlertStats`, fleet-report queries.
   Run the duplicate-function check (symbol registry / grep) before adding anything.

## Tools (v1, read-only)
- `search_clients(query)`, `get_client(id)`: business, individual/business type, contacts (permissioned), locations, device count.
- `list_devices(filters)`, `get_device(id)`: status, agent version, OS, last seen, pending patches, current open alerts.
- `get_device_health(id)`: latest check results by type (cert expiry, backups, disk, scheduled tasks, ...) with severity and the plain-language reason.
- `list_alerts(filters)`, `get_alert(id)`: with timeline (triggered, escalations sent, acknowledged, auto-cleared and why).
- `fleet_summary()`: counts by severity/status, agents not updated, stale agents, open alerts by client.
- `what_changed(since)`: new/resolved alerts, devices that went offline/online, agent updates, notable check flips. Highest-value tool for morning briefings.
- `patch_status(client|device)`, `backup_status()`, `cert_expiries(within_days)`.
- `open_tickets(filters)`, `get_ticket(id)` (service requests), `overdue_invoices()` (needs `view.invoices.enable`).
- `explain_alert(id)`: runs describeAlert and adds the remediation guidance the Fix buttons use (text only).
Resources: client and device pages as read-only resources. Prompts: `morning_briefing`, `client_review(client)`,
`why_is_this_failing(device)`.

## Later phases (not v1)
- Write tools with confirmation tokens and `manage.*` permissions: acknowledge/resolve alert, create ticket,
  add note, ignore a certificate, run a SAFE allow-listed remediation (never arbitrary scripts), the
  Reassign/Convert tool (see reassign-convert-tool.md). Every write: preview first, then commit with a
  short-lived confirm token; always audited and undoable where possible.
- Client-scoped MCP (their business only; hides staff-only fields).
- Subscriptions/notifications ("tell me when X goes critical") if the clients support it.

## Architecture
- Streamable HTTP MCP endpoint mounted on the existing Express backend (e.g. `/mcp`), using the official
  MCP TypeScript SDK (verify ES-module compatibility with the backend). Alternatively a separate small
  process behind the same Cloudflare Tunnel hostname; decide after a spike. Keep tool handlers thin
  wrappers over services; no SQL in handlers.
- Auth: personal access tokens first (hashed at rest, per-employee, scoped, expiring, revocable, shown once,
  UI under Security & Permissions, last-used audit), then OAuth per the current MCP authorization spec for
  clients that need it. Token -> employee -> existing permission resolution.
- Exposure: through the Cloudflare Tunnel; add per-token rate limits and the fail2ban-style hand-off for bad tokens.
- Config: system setting to disable the whole MCP layer instantly (kill switch), default OFF until enabled.

## Validation gates
Service-level tests per tool: permission denied, tenant isolation (a client token never sees another
business), output size/secret-leak scan (assert no field named token/password/secret), prompt-injection
fixtures stay inert in output, rate limit, audit row written, kill switch. Contract test with the MCP SDK
client against a local server. Browser/real-client smoke test on the local scratch copy before any
prod enable. Backend 3 known env-only failures stay the baseline.

## Rollback
Kill switch + token revocation; endpoint removal is a roll-forward commit. Read-only v1 cannot change data.

## Open questions for Louis
1. First consumer: Claude (desktop/web connector) only, or also other MCP clients?
2. v1 staff-only, or build the client-scoped variant early?
3. Which questions would you ask first? (The tool list above is a guess; rank it.)
4. OK for `overdue_invoices` and contact details to be exposed to technicians, or manager/executive only (RBAC keys decide)?
