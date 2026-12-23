# AGENTS.md — Romero Tech Solutions Development Guide

This file is the authoritative source of truth for working on RTS. Read it fully before making changes. **Review this file before each new task.**

RTS is the web application of Romero Tech Solutions: a React + TypeScript frontend and an Express + PostgreSQL backend, with an employee dashboard and a client portal (`/clogin`), running in production on fedora.local.

**Local checkout (Mac):** `/Users/louis/RomeroTechSolutions/romero-tech-solutions`

## Session Start: Deferred Work Check

**At the start of each session, read `docs/DEFERRED_WORK.md` and ask Louis
whether any listed proposal should be implemented.** Those items are
deliberately unbuilt (each needs his product decision or a coordinated
release) — never start one unasked, and never let the list go stale: if a
proposal gets built, remove it from the doc in the same change.

## Outside agents push here: fetch before you act (Louis, 2026-10-12)

"There is a Muse agent running in the cloud that will occasionally do evolution updates of a given repo. We'll have to make sure to do fetches/pulls occasionally and not assume our main/branches are the most up-to-date." Always `git fetch` before every review, merge, branch cut, and subagent brief (state the base sha); re-fetch right before any push/merge/tag and STOP if the base moved. Never assume local main/branches are current — multiple agents and the prod host push here.

## Development Philosophy

- **No stubs.** If you can't implement it now, don't fake it with a placeholder — say so explicitly.
- **No assumptions.** Never guess at table names, column names, function signatures, or whether a tool/utility exists. Check first. Assumptions cause silent breakage downstream.
- **No silent feature drops.** Refactoring and lint cleanups must NEVER remove functionality. Always `git diff` before staging. A previous incident: ESLint cleanup accidentally removed the "Add Business → Service Location → Client" workflow. Be paranoid about this.
- **RBAC over role checks.** Permissions are configurable; role checks are not. (See `docs/agents/rbac-and-tenancy.md`.)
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

## Production safety

For DB access, you can `ssh -L 5434:localhost:5434 fedora.local` to tunnel to prod Postgres (the `rts-box` instance) if you want to read prod data — but **never write from local**. Password is `DB_PASSWORD` in `~/romero-tech-solutions/backend/.env` on fedora.local.

## Testing Posture

**Honest disclosure**: automated test coverage is sparse. Most stability comes from manual smoke-testing the affected flows. Adding tests is welcome (especially for permission resolution, DST conversion, Stripe webhook signature verification) but **don't pretend coverage exists where it doesn't**.

## Instruction files

- If these instruction files (CLAUDE.md, AGENTS.md, and the docs they link) are tracked in git, commit any change you make to them. Never leave them dangling in the working tree.

## Where to read next

| When the task involves | Read |
|---|---|
| Stack, directory layout, dependency direction | `docs/agents/architecture.md` |
| Permissions, roles, any client-facing endpoint or business-owned data | `docs/agents/rbac-and-tenancy.md` |
| Login, sessions, MFA, CSRF, rate limiting, intrusion jails | `docs/agents/auth-and-security.md` |
| Dates, rate tiers, service hours, time entries (including their tests) | `docs/agents/timezone.md` |
| Schema, queries, migrations, backups | `docs/agents/database.md` |
| fedora.local, services, restarts, ports, URLs, host scripts | `docs/agents/production.md` |
| Version bumps, tagging, shipping | `docs/agents/release.md` |
| Running the app locally | `docs/agents/local-dev.md` |
| UI text, translations, form validators, browser-state debugging | `docs/agents/frontend.md` |
| The RTS monitoring agent | `docs/agents/monitoring-agent.md` |
| Slash commands, review agents, PRPs, journal, key documents | `docs/agents/workflow.md` |
