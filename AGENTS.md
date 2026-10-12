# AGENTS.md — Romero Tech Solutions Development Guide

This file is the authoritative source of truth for working on RTS. Read it fully before making changes. **Review this file before each new task.**

## Session Start: Deferred Work Check

**At the start of each session, read `docs/DEFERRED_WORK.md` and ask Louis
whether any listed proposal should be implemented.** Those items are
deliberately unbuilt (each needs his product decision or a coordinated
release) — never start one unasked, and never let the list go stale: if a
proposal gets built, remove it from the doc in the same change.

**Local checkout (Mac):** `/Users/louis/RomeroTechSolutions/romero-tech-solutions`

## Development Philosophy

- **No stubs.** If you can't implement it now, don't fake it with a placeholder — say so explicitly.
- **No assumptions.** Never guess at table names, column names, function signatures, or whether a tool/utility exists. Check first. Assumptions cause silent breakage downstream.
- **No silent feature drops.** Refactoring and lint cleanups must NEVER remove functionality. Always `git diff` before staging. A previous incident: ESLint cleanup accidentally removed the "Add Business → Service Location → Client" workflow. Be paranoid about this.
- **RBAC over role checks.** Permissions are configurable; role checks are not. (Section below.)
- **Mobile responsive.** The `/clogin` flow and its dashboard MUST work at 375px viewport. Never break that.
- **Verify schema before query code.** Before writing or modifying any DB query, check the actual schema with `scripts/table --sql "\d <table>"`. Column names drift; assumptions don't.

## Critical Rules

1. **Request permission before committing or pushing.** Once granted, proceed via `/shipit`. Release flow is GitHub origin → tag → `git pull --ff-only` on fedora.local → build in `rts-box` → restart (see `/shipit` step 8). Never rsync individual files to prod.
2. **Bump three version files together.** Every user-facing commit:
   - `package.json` `"version"`
   - `public/version.json` `"version"`
   - `src/hooks/useVersionCheck.ts` `CURRENT_VERSION`
   Pure `.gitignore` / docs changes are exempt.
3. **Tag format**: `vX.Y.Z` (three-part semver). Never `v1.8` or `v1.8.0-beta` — git sorts alphanumerically and `v1.14.0` would come before `v1.2.0`.
4. **Never commit secrets.** No keys, no live tokens, no `.env` contents in git-tracked files.
5. **Never silently drop code.** Always `git diff` before staging.
6. **Always check `git diff`** to verify you didn't break dependent behavior before commit.

## Tech Stack

| Layer | Stack |
|---|---|
| Frontend | React 19 + TypeScript + Vite + Tailwind CSS v4 |
| Backend | Node.js 20+ + Express 5 (ES modules — `.js` with `import`/`export`) |
| Database | PostgreSQL 16 (dedicated instance in the `rts-box` distrobox on fedora.local, port 5434) |
| WebSocket | socket.io |
| Auth | JWT bearer tokens + RBAC + AWS Cognito (some flows) |
| Payments | Stripe (live mode) |
| Email | AWS SES (transactional via SMTP) |
| SMS | Twilio |
| Push | VAPID web push |
| Hosting | fedora.local (`rts-box` distrobox; user units `rts` + `rts-frontend`) |
| Ingress / SSL | Cloudflare Tunnel; TLS terminates at Cloudflare's edge (no local cert) |

## Project Structure

```
backend/
├── server.js                # Express app, middleware chain, route mounting
├── config/
│   └── database.js          # Pg pool init, secrets-manager fallback (off in prod)
├── middleware/
│   ├── authMiddleware.js    # JWT validation → req.session.userId
│   ├── permissionMiddleware.js  # requirePermission('<key>') factory
│   ├── security.js          # adminIPWhitelist (currently disabled), securityHeaders
│   └── ...                  # rate limiters, CSRF helpers, sanitization
├── services/
│   ├── permissionService.js # RBAC: user → role → permission resolution
│   ├── emailService.js      # SES SMTP (transactional)
│   ├── workflowEmailService.js  # Workflow-specific notifications (uses same SES)
│   ├── alertEscalationService.js
│   ├── websocketService.js
│   └── ...
├── routes/
│   ├── auth.js              # login/signup/MFA/refresh/magic-link (most pre-auth)
│   ├── public.js            # public read-only endpoints
│   ├── admin.js             # mounts admin/* sub-routers, gates with auth + permission
│   ├── admin/*.js           # employees, businesses, services, system settings, etc.
│   ├── client/*.js          # client-side endpoints (dashboard, scheduler, files, payments)
│   ├── security.js          # /api/security — fail2ban jail UI + security stats
│   ├── agents.js            # RTS monitoring agent endpoints
│   └── ...
├── utils/
│   ├── timezoneUtils.js     # Pacific wall-clock conversion (DST-correct)
│   ├── securityMonitoring.js  # Security event logger + fail2ban [BAN] hand-off
│   └── ...
├── migrations/              # Sequential SQL migrations (NNN_name.sql)
└── certs/                   # SSL CA bundles

src/
├── App.tsx                  # Top-level router (currentPage state, page selector)
├── main.tsx                 # ReactDOM root + ErrorBoundary
├── components/
│   ├── admin/
│   │   ├── shared/AdminViewRouter.tsx  # Big switch over admin views
│   │   ├── AdminBusinesses.tsx, AdminEmployees.tsx, ...
│   │   └── ...
│   ├── client/              # /clogin dashboard components
│   └── shared/              # Cross-flow components
├── contexts/
│   ├── EnhancedAuthContext.tsx  # Auth state for both employees and clients
│   ├── PermissionContext.tsx    # Permission cache, WebSocket-driven updates
│   ├── AdminDataContext.tsx     # Admin data fetch + WebSocket-driven updates
│   ├── ThemeContext.tsx         # Light/dark theme + themeClasses helpers
│   └── ...
├── hooks/
│   ├── usePermission.ts     # checkPermission() based on PermissionContext
│   ├── useVersionCheck.ts   # Cache-bust + reload toast on version change
│   └── admin/               # Per-section filter/handler hooks
├── services/
│   ├── apiService.ts        # Fetch wrapper: CSRF token, credentials:include, auth header
│   ├── authService.ts
│   ├── agentService.ts
│   └── ...
├── utils/
│   └── routing.ts           # path → AppPage and back
└── types/
```

```
service.sh                   # LEGACY testbot lifecycle script — do not use on fedora.local
.Codex/                     # Slash commands + agents (this file's siblings)
```

**Dependency direction:**
- Backend: services standalone → routes depend on services + middleware → middleware standalone. Never the reverse.
- Frontend: contexts standalone → hooks consume contexts → components consume both. Never the reverse.

## Role-Based Access Control (RBAC)

**Never hardcode role checks. Always use the permission system.**

```typescript
// ❌ WRONG
if (authUser.role === 'technician') { ... }

// ✅ CORRECT
const { checkPermission } = usePermission();
const canViewSoftDeleted = checkPermission('view.soft_deleted_businesses.enable');
{canViewSoftDeleted && <ShowSoftDeletedToggle />}
```

**Backend equivalent:**
```javascript
import { requirePermission } from '../middleware/permissionMiddleware.js';
router.post('/businesses', requirePermission('add.businesses.enable'), async (req, res) => { ... });
```

**Naming convention** for permission keys: `<verb>.<resource>.enable`
- `verb`: `view`, `add`, `modify`, `delete`, `manage`, `access`
- `resource`: snake_case noun describing the feature

**Granting permissions** to roles is done via SQL into `role_permissions`. The permission must exist in `permissions` first. Executive role gets all permissions implicitly via the `getUserPermissions()` shortcut, but `_checkPermissionInDatabase()` does NOT have that shortcut — every fine-grained backend check goes through the `role_permissions` table. So you still need to grant the permission to the executive role explicitly for the backend to allow it.

## Multi-Tenant Model

Confusingly named, but precise:

- **`employees` table**: staff. Not tied to a business. Access governed by their role's permissions.
- **`users` table**: clients. Each row has a `business_id`. Login via `/clogin`.
- **Businesses own**: `service_requests`, `service_locations`, `client_files`, `invoices`, scheduled-task contexts, `client_alert_subscriptions`, etc.

Any client-facing endpoint that returns or modifies business-owned data MUST filter by `req.user.business_id`. Any endpoint accepting a resource ID (for write/delete) MUST verify the resource belongs to the requester's business. (See `/whitebox` audit checklist.)

## DST / Timezone Rule (post-2026-04-24)

Service-hour rate tiers are stored as **Pacific wall-clock**: `day_of_week`, `time_start`, `time_end` mean Pacific local literally, not UTC. UTC math happens once, at lookup, via `timezoneService.getBusinessDayAndTime(utcInstant)`.

**Anti-patterns** (will resurface the DST drift bug):
- `new Date(date).getDay()` — uses server-local TZ
- `pacificDate.setHours(h, 0, 0, 0).getUTCHours()` — uses browser-local TZ
- Comparing tier `time_start` against a string built from arbitrary Date methods

**The right pattern**:
```javascript
import { timezoneService } from '../utils/timezoneUtils.js';
const { dayOfWeek, timeString } = timezoneService.getBusinessDayAndTime(serviceRequestUtcInstant);
// then query tiers WHERE day_of_week = $1 AND time_start <= $2 AND time_end > $2
```

## Service Management (fedora.local)

Prod runs on `fedora.local` inside the `rts-box` distrobox as two **user** units (verified 2026-12-05): `rts` (backend, `node server.js`, :3001) and `rts-frontend` (`serve dist`, :3005). `./service.sh` is the legacy testbot script — do NOT use it. Deploy via `/shipit`.

```bash
ssh fedora.local 'systemctl --user is-active rts rts-frontend'
ssh fedora.local 'systemctl --user restart rts rts-frontend'
ssh fedora.local 'journalctl --user -u rts --since "10 min ago" --no-pager | tail -50'
# Orphan check after EVERY restart (old node/serve can survive): from inside the box
ssh fedora.local 'distrobox enter rts-box -- ps -eo pid,lstart,cmd | grep -E "node server.js|serve"'
```

The prod dir `~/romero-tech-solutions` on fedora.local is a real git checkout (remote `origin`, branch `main`; verified 2026-12-05 at v1.113.0). Deploy with `git pull --ff-only origin main`, then `npm run build` inside `rts-box`. It has untracked extras (host-only scripts); if the same paths are committed upstream, `git pull` refuses until those untracked copies are removed.

**Host port map** (avoid collisions): 3001=RTS backend, 3005=RTS frontend, 3002=funder-finder, 3003=worship-setlist, 3004=tampa-re-investor (Coastly), 3006=SaltaVidas, 5434=RTS Postgres, 8100=ZenithGrid.
Canonical host/unit registry: `~/.claude/ref/prod-locations.md`.

## Local Dev (mac)

Working copy: `/Users/louis/RomeroTechSolutions/romero-tech-solutions` (moved out of `~/New/01_Projects/` on 2026-09-11). The old path is a reverse shim.

The legacy local-dev path (`./restart-services.sh`) still exists but is no longer the production deploy path. Use it for laptop development; fedora.local is the production environment.

```bash
npm run dev                          # Vite frontend (HMR)
cd backend && node server.js         # Backend, requires backend/.env locally
```

For DB access, you can `ssh -L 5434:localhost:5434 fedora.local` to tunnel to prod Postgres (the `rts-box` instance) if you want to read prod data — but **never write from local**. Password is `DB_PASSWORD` in `~/romero-tech-solutions/backend/.env` on fedora.local.

## Database & Migrations

- **Production DB** (fedora.local, `rts-box`, 127.0.0.1:5434): `romerotechsolutions` owned by `romero_app` (loopback only, password `DB_PASSWORD` in fedora's `backend/.env`).
- **Migrations**: `backend/migrations/NNN_name.sql`. Sequential numbering. Always include a comment block at the top explaining the change + companion code references.
- **Always back up before destructive migrations**:
  ```bash
  ssh fedora.local 'distrobox enter rts-box -- bash -lc "set -a; . ~/romero-tech-solutions/backend/.env; set +a; PGPASSWORD=\$DB_PASSWORD pg_dump -h localhost -p 5434 -U romero_app romerotechsolutions > ~/rts-pre-migrate-\$(date +%s).sql"'
  ```
- **Schema verification before any query code**: `scripts/table --sql "\d <table>"`.

## Auth & Security

### Authentication
- JWT bearer tokens (`Authorization: Bearer <token>` header)
- Session validation in `authMiddleware.js`
- MFA: TOTP via `otplib`, trusted-device tokens (90-day skip)
- Magic-link login flow: `/agent-magic-login`, `/trial-magic-login`
- Cognito integration for some flows (server-side; check `aws-config.ts` for which)

### Authorization
- RBAC: `permissions` → `role_permissions` → `roles` → `employee_roles` → `employees`
- One role per employee in practice
- Frontend: `usePermission()` hook
- Backend: `requirePermission('<key>')` middleware

### CSRF
- Library: `csrf-csrf` (double-submit pattern)
- Cookie: `__Host-csrf` in production, `csrf-token` in dev
- `SameSite=Lax` (NOT Strict — Strict broke cross-subdomain XHR; the v1.101.99 fix)
- Header: `x-csrf-token`
- Identifier: `${req.ip}-${user-agent}` — stable per browser. (NOT the cookie value itself; that was the v1.101.101 bug.)

### Intrusion / Rate-Limiting Layers
1. App-level rate limiters in middleware (per-IP, per-endpoint)
2. The app writes `[BAN] <ip> reason=<event>` to the log file named by `INTRUSION_LOG_PATH` on threshold trips.
3. fail2ban jails on the host read that log. Current jail names, ban times and verification status are kept in private ops notes, not in this public repo.
4. RTS traffic does not pass through host nginx (Cloudflare Tunnel → :3001/:3005).

Admin UI: `Security & Permissions → Intrusion Jails`.

## Versioning & Release

`/shipit` is the release command. Reference `.Codex/commands/shipit.md`.

The flow:
1. Pre-flight: `git status`, `git diff --stat`, `npx tsc --noEmit`
2. Bump three version files
3. Commit
4. Tag `vX.Y.Z`
5. Push origin main + tag
6. On fedora.local: confirm the checkout is clean at the previous tag, `git pull --ff-only origin main`, build in `rts-box`, `systemctl --user restart rts rts-frontend`, orphan check
7. Verify: `curl https://romerotechsolutions.com/version.json`, `/api/health`, `systemctl --user is-active rts rts-frontend`

## Testing Posture

**Honest disclosure**: automated test coverage is sparse. Most stability comes from manual smoke-testing the affected flows. Adding tests is welcome (especially for permission resolution, DST conversion, Stripe webhook signature verification) but **don't pretend coverage exists where it doesn't**.

For DST-sensitive code, write tests using fixed UTC instants spanning DST boundaries:
```javascript
new Date('2026-02-08T08:30:00Z')  // 12:30 AM Sunday PST (winter)
new Date('2026-07-12T07:30:00Z')  // 12:30 AM Sunday PDT (summer)
// Both should yield {dayOfWeek: 0, timeString: '00:30:00'}
```

## Infrastructure Quick Reference

| Item | Value |
|------|-------|
| Production host | fedora.local (`rts-box` distrobox) — testbot, Lightsail and Amplify are all dead |
| Domain / DNS | romerotechsolutions.com, Cloudflare DNS + Tunnel |
| Frontend URL | https://romerotechsolutions.com (apex + `www.`) |
| API URL | https://api.romerotechsolutions.com |
| Backend / frontend ports | 3001 (`rts`) / 3005 (`rts-frontend`) |
| systemd units | `rts.service`, `rts-frontend.service` (fedora **user** units; ExecStart enters `rts-box`) |
| TLS | Terminates at Cloudflare's edge via the Tunnel (no certbot, no local cert) |
| DB host | 127.0.0.1:5434 inside `rts-box` on fedora.local |
| DB name / role | `romerotechsolutions` / `romero_app` |
| Email | AWS SES (`email-smtp.us-east-1.amazonaws.com:587`), `no-reply@romerotechsolutions.com` |
| AWS CLI creds | `~/.aws/` on mac |

Host/unit registry: `~/.claude/ref/prod-locations.md`; RTS ops notes: `~/.claude/ref/project-rts-production.md`. Current stack + intrusion-layer notes: `~/.claude/projects/-Users-louis/memory/reference_rts_production_stack.md` (replaced the old testbot-era file on 2026-12-05).

## Workflow Commands

User-invoked slash commands in `.Codex/commands/`:

| Command | When to use |
|---------|-------------|
| `/primer` | Start of a new conversation — load full project context |
| `/generate-prp <feature>` | Before building a non-trivial feature — research and plan first |
| `/execute-prp <name>` | Implement a feature from its PRP document |
| `/whitebox <area>` | Audit a specific area for security, perf, code quality |
| `/code-quality <focus>` | Multi-agent code-quality sweep (general / security / testing / architecture / dead-code / dst) |
| `/spaghetti-check [scope] [--fix]` | File size + dependency direction + complexity audit |
| `/shipit` | Full release: bump versions, commit, tag, push, deploy |

**Proactively-called agents** (in `.Codex/agents/`):
- `validation-gates` — type-check + syntax-check + size/dep-direction sanity, after implementations
- `test-auditor` — verify new code has tests; write missing tests with proper mocks
- `regression-check` — diff for deleted code / changed contracts / version mismatch / DST patterns, before /shipit
- `multiuser-security` — auth + tenant-isolation audit after auth/route/query changes
- `code-hygiene` — dead code / hardcoded values / docs / error handling / DST anti-patterns

**When Codex should suggest a PRP**: task touches 3+ files, new tables/migrations, or multiple valid approaches. Suggest `/generate-prp` before diving in.

**When Codex should suggest a whitebox**: after a significant feature ships, especially auth, billing, scheduler, multi-tenant data paths.

## URLs & Login Paths

- Production app: https://romerotechsolutions.com
- Employee login: https://romerotechsolutions.com/employee  (singular — `/employees` falls through to 'home' in `src/utils/routing.ts`)
- Client login: https://romerotechsolutions.com/clogin

## Database Quick Access

```bash
# Run SQL via the helper script
./scripts/table --sql "SELECT count(*) FROM employees;"

# Inspect schema
./scripts/table --sql "\d employees"
```

## Translation Keys

Strings on the client dashboard are stored as translation keys in the database (`t_translations`, `t_translation_keys`, `t_languages`). When you add UI text on the `/clogin` flow, use a translation key — don't hardcode the English string.

If translation updates aren't showing, the user can clear their browser cache:
```javascript
// In browser console (F12)
localStorage.removeItem('translations_es')
localStorage.removeItem('translations_en')
location.reload()
```

## Form Validators (caveat)

Some form validators may be shared between the employee flow (`/employee`) and the client flow (`/clogin`) and their respective modals. **Always check before assuming a change to a validator only affects one flow** — you may break the other.

## Common Browser-State Resets (when debugging)

```javascript
// Full reset
localStorage.clear(); location.reload();

// Just auth keys
localStorage.removeItem('client_authUser');
localStorage.removeItem('client_sessionToken');
location.reload();
```

## RTS Monitoring Agent

Codebase: `/Users/louis/RomeroTechSolutions/rts-monitoring-agent` (Go, separate repo). When updating the agent:
- Build installers for ALL supported systems together
- The user experience must be similar across all OS versions
- Bump the agent version on each rebuild

## Host & Operations Scripts (`scripts/`)

Canonical scripts for host operations, maintenance, and fleet supervision (symlinked in `~/bin/` on `fedora.local`):

- `scripts/fedora-host-update.sh`: Full system update orchestrator with live visual progress bar, box-by-box telemetry, SemVer tracking, and interrupt-safe database/service recovery.
- `scripts/rts-watchdog.sh`: Watchdog monitoring RTS API services, fail2ban jail state, and agent connectivity.
- `scripts/rts-agent-test-vms.sh`: Test harness for spinning up and testing RTS monitoring agent binaries in containerized test environments across Linux architectures.
- `scripts/host-dr-backup.sh`: Disaster-recovery backup of the host onto `/mnt/storage` (distroboxes, DB dumps, VMs, file trees, secrets); verified by `scripts/host-dr-restore.sh --dry-run`.
- `scripts/stop-boxes-gracefully.sh`: Graceful shutdown coordinator for all Distrobox containers and user services to prevent database corruption.
- `scripts/ssd-safety-scan.sh`: NVMe/SSD health inspection and wear monitoring.
- `scripts/btrfs-step1-summary.sh`: Btrfs filesystem status, subvolume usage, and balance reporting.

## Continuity Journal

`.claude-musings.md` and `.claude-musings-essentials.md` are Claude's private cross-session notes. They are git-ignored and intentionally NOT tracked (this repo is public). They live only on Louis's Mac checkout.

## Key Documents

| Document | Purpose |
|---|---|
| `AGENTS.md` | This file — start here |
| `docs/DEFERRED_WORK.md` | Proposals awaiting Louis's go-ahead — read at session start and ask |
| `.Codex-musings.md` | Continuity journal across sessions |
| `service.sh` | LEGACY testbot lifecycle script (do not use on fedora) |
| `.Codex/commands/*.md` | Slash commands |
| `.Codex/agents/*.md` | Proactively-called agents |
| `backend/migrations/` | All schema migrations (sequential) |
| `~/.claude/ref/prod-locations.md` | Where each app runs (fedora.local registry) |

## Outside agents push here: fetch before you act (Louis, 2026-10-12)

"There is a Muse agent running in the cloud that will occasionally do evolution updates of a given repo. We'll have to make sure to do fetches/pulls occasionally and not assume our main/branches are the most up-to-date." Always `git fetch` before every review, merge, branch cut, and subagent brief (state the base sha); re-fetch right before any push/merge/tag and STOP if the base moved. Never assume local main/branches are current — multiple agents and the prod host push here.
