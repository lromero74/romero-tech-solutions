# PRP: Reassign / Convert tool (business <-> individual, move device, move user)

Status: PLANNED, not started. Requested by Louis 2026-12-06 after the manual conversion of
an owner login account (business -> individual) and the Fedora.local / MacBook reassignments (done by SQL).
Decisions: all three operations, one guided tool; **RBAC-controlled** (configurable permission keys,
default-granted to executive and manager via `role_permissions`; never a role check).

## Context & goal
Staff currently need SQL to (a) convert a business to/from an individual, (b) move a device to another
business/location, (c) move a user to another business. We did all three by hand on 2026-12-06
(backups: `~/rts-*-before-*.csv` on the production host). Goal: a guided,
previewed, audited, undoable UI under Administration. Desktop + 375px portrait/landscape (staff dashboard rule).

## What we learned doing it by hand (design inputs)
- An "individual" = `businesses` row with `is_individual=true` and one `users` row. Display name for
  individuals comes from the user's first/last (admin list), NOT `business_name`, which the create-individual
  route fills with the hack `Individual: <email>`. Louis dislikes that hack.
- The device list only resolved the person's name when `users.is_primary_contact = true`; otherwise it fell back
  to `business_name`. (Code fix in v1.121.3: lateral join, primary first, else earliest user.)
- `is_individual` only affects display (person vs business name on lists, invoices, pay page). It does NOT
  affect pricing or access. Verify again before building (grep `is_individual`, `isIndividual`).
- A device belongs to a business via `agent_devices.business_id` and a location via `service_location_id`.
  Moving a user to a new business strands the old business's devices from that user's client dashboard
  (client endpoints filter by `req.user.business_id`). The preview MUST show this.
- No unique constraint on service_locations addresses or business names, so duplicate names/addresses are
  legal; the tool should still warn on an exact duplicate business name.
- Data tied to a user id (e.g. `agent_commands.requested_by`) is unaffected by a business move because the
  user id stays the same.

## Audit requirement (Louis, 2026-12-06: "any such moves should be part of an audit log")
EVERY move or conversion, whether done through this tool, the existing edit modals (business type, device
business/location, user business) or any future API/MCP write tool, MUST write an audit-log entry in the same
transaction as the change: actor (employee id + name + IP/user agent), operation, subject (type, id, display
name), full before and after values (business_id, service_location_id, is_individual, display_name,
user names), the reason text the actor typed (required, bounded), and a link to the
`entity_conversion_log` row for undo. If the audit write fails the change rolls back (no unaudited moves).
Use the existing `auditLogService` / `actionAuditService` event types (add new event types, do not create a
third mechanism) and surface them in the existing audit-log viewer with a filter for "assignments and
conversions". The existing edit paths (`PUT /businesses/:id`, `PATCH /agents/:id`, `PUT /users/:id`) that can
already change business/type/location must be brought under the same audit hook in this work. Test: a
failing audit insert rolls the move back; every operation produces exactly one audit entry.
Backfill: the 2026-12-06 manual SQL moves (owner account renamed to a personal name, RTS business type
flip, MacBook locations / primary contact) get retroactive audit entries marked "performed by SQL at Louis's
request" once the audit event types exist.

## Blueprint
### Schema (migration NNN, next sequential; include rollback SQL and companion-code comment)
- `businesses.display_name text NULL`: the human label shown everywhere; backfill from individuals' user names;
  new individuals no longer get the `Individual: <email>` hack in anything user-facing (keep `business_name`
  populated for compatibility/uniqueness, but all lists/invoices read `COALESCE(display_name, business_name)`).
- `entity_conversion_log` (id, performed_by employee_id, operation enum, subject_type/id, before jsonb,
  after jsonb, created_at, undone_at, undone_by): the undo source of truth, in addition to
  `actionAuditService` / `auditLogService` entries (reuse those; do not add a third audit mechanism).
- Permission keys (insert into `permissions`, grant to executive AND manager in `role_permissions` explicitly;
  executive needs the explicit row for backend checks, see CLAUDE.md):
  `manage.business_conversions.enable`, `manage.device_assignments.enable`, `manage.user_assignments.enable`
  (view history: `view.conversion_history.enable`).

### Backend (`backend/routes/admin/conversions.js`, service `backend/services/entityConversionService.js`)
- `POST /api/admin/conversions/preview` (dry run, no writes) and `POST /api/admin/conversions/apply`,
  one body shape per operation: `convert_business_type`, `move_device`, `move_user`.
- Apply = one transaction; re-validates everything the preview computed (never trust the preview); writes
  log + audit rows; broadcasts the websocket update used by `AdminDataContext`.
- `POST /api/admin/conversions/:id/undo`: only if nothing has changed since (compares current rows to `after`).
- Validation: UUIDs, enum operations, trimmed bounded strings, parameterised SQL only; reject moving the
  last remaining user out of a business without choosing what to do with the empty business; individual
  conversion requires exactly one user.
- Preview content (plain language): counts and names of devices, locations, open alerts, open tickets,
  invoices, files, storage quota, who loses/keeps client-dashboard visibility.

### Frontend
- New admin view "Reassign / Convert" (Administration menu, gated by the permission keys through
  `usePermission`), wizard: pick operation -> pick subject -> pick target -> preview -> confirm (type the
  subject name for destructive-feeling moves) -> done + undo link.
- Entry points: "Convert" in the business edit modal, "Move" in AgentEditModal (business + location picker
  that filters locations by business), "Move" on client edit.
- Also replace every place showing `Individual: <email>` with the display helper (single shared helper in
  `src/utils`, mirrored by one backend helper; add a parity test).
- Mobile: 375px portrait and landscape, test in the devframe harness (see local test env memory).
- Inputs are form inputs: escape/validate (global rule: protect forms against injection).

## Validation gates
Backend `node --test` for the service (preview == apply outcome, rollback on mid-failure, undo, permission
denied for roles without the key, cross-business isolation), jest for UI and the display-name helper,
`tsc -p tsconfig.app.json` per-file no-new-errors vs base, build, plus a browser pass on the local scratch
copy (individual<->business, device move, user move, undo) at 375/667 and desktop.

## Rollback
Roll forward. Migration rollback: drop `display_name`/log table; permissions removable by SQL.
The undo endpoint is the data-level rollback for any conversion.

## Open questions for Louis
1. Should converting to an individual also rename the business row to the person's name (stored
   `display_name`) and drop the `Individual:` text from `business_name`, or only change display?
2. Should a user move also be allowed to bring that user's old business devices along (offered in the preview)?
3. Notify the affected client by email when their account is moved? (Default: no.)
