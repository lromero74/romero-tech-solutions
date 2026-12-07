# PRP: Safe host package updates from the dashboard ("maintenance window")

Status: PLAN ONLY, nothing built. Written 2026-12-07 after web v1.123.0 / agent v1.37.0.

## Problem
A plain host `dnf update` on a host that runs containers can desync them (SELinux policy reload, then podman/crun out of sync). On fedora.local (2026-11-26) it broke 8 of 14 containers. The sanctioned path there is a host wrapper script that stops workloads, updates, recycles and restores. v1.123.0 lets an admin BLOCK a manager per device (dnf is blocked on fedora.local). That is a guard, not a way to update from the dashboard.

## Hard rule: no assumptions about other Linux hosts
Hosts differ (no containers, rootful docker, different wrapper, none at all). Therefore:
1. Default for every device is today's behaviour. Nothing changes unless an admin sets a rule or the host owner configures a procedure.
2. The DASHBOARD NEVER SENDS A COMMAND LINE. A compromised server must not be able to run arbitrary code as a host user. The host owner declares the procedure LOCALLY; the dashboard can only say "run the procedure this host declared".
3. Containers detection (`containers_detected`) stays a suggestion only.
4. No RTS-specific script names or paths in code defaults.

## Design
### A. Host-declared maintenance procedure (agent, local config)
`/etc/rts-agent/config.yaml` (root-owned, written by the host owner, not by the server):
```yaml
maintenance_window:
  enabled: true
  command: /home/louis/bin/fedora-host-update.sh   # absolute path, must exist, not world-writable, owned by root or run_as
  args: []                                         # fixed argv, no shell
  run_as: louis                                    # optional; uses runuser + XDG_RUNTIME_DIR/DBUS env for user systemd
  timeout_minutes: 120
  dry_run_args: ["--dry-run"]                      # optional; enables a Preview button
```
Agent validates on load (absolute path, regular file, executable, not group/world-writable, user exists) and reports a heartbeat fact `maintenance_window_available` (bool) and `maintenance_window_dry_run` (bool). Nothing else about the procedure leaves the host.

### B. New command `run_maintenance_window` (agent)
- Params: `{ dry_run: bool }` only. No path, no args from the server.
- Refuses unless config is valid; one at a time (flock in /var/lib/rts-agent/locks); hard timeout; output captured to a bounded log file in /var/lib/rts-agent/maintenance/<command_id>.log.
- Runs DETACHED (setsid / systemd-run scope) so it survives the agent or backend restarting, because the wrapper stops the RTS backend itself on fedora.local.
- Result is persisted to /var/lib/rts-agent/maintenance/<command_id>.json (exit code, start/end, tail of log). On the next successful heartbeat/poll the agent reports any unreported finished window (idempotent by command id). The dashboard shows "in progress" until then.
- To verify first (not yet checked): how commands/commands.go reports results and whether a late report for an old command id is accepted by backend routes/agents/commands.js.

### C. Backend + dashboard
- Migration: `maintenance_window_available`, `maintenance_window_dry_run` columns on agent_devices (nullable booleans from heartbeat); command type allow-listed; `requires_approval` honoured.
- New permission `execute.maintenance_window.enable` (executive + manager grants explicit in role_permissions, like 109). Separate from `modify.device_update_rules.enable`.
- Endpoint reuses POST /api/agents/:id/commands with `command_type: run_maintenance_window`; backend rejects unless device reports `maintenance_window_available`; audit row via actionAuditService (actor, device, dry_run). Rate limit: one active per device.
- UI (agent details, next to Package update rules): shows "Maintenance window" card ONLY when the device reports it. Buttons: Preview (if dry run supported) and Run (confirm dialog stating what the host declared is unknown to the dashboard, that services on that host may go offline for a while, and that results appear when the host returns). In the Update UI, when a manager is blocked and the device offers a window, point to it instead of a dead button.
- Status/history: show last runs (start, duration, exit code, log tail) from command results.

### D. Wrapper script (fedora-host-update.sh) adjustments
- Exit codes meaningful (0 ok, non-zero partial) and a final machine-readable summary line; already restores always.
- Optional lock so a manual SSH run and a dashboard run cannot overlap.

## Security checklist
- Server cannot choose command/args/user. Config file is the only authority; agent re-validates path/owner/mode at EVERY run (TOCTOU: open by fd/stat after exec check, refuse symlinks).
- Env scrubbed; fixed PATH; no shell; args fixed.
- Output bounded and treated as untrusted text in the UI (React text only).
- Audit every Preview/Run; client users never see any of it (strip fields like rdp/update rules).
- Windows/macOS: feature is a no-op (config absent => unavailable).

## Rollout
1. Agent release (new command, config validation, heartbeat facts) , verify signatures.
2. Web release (migration first, permission, UI).
3. Host owner adds the `maintenance_window` block to fedora.local config; verify `available` shows; run Preview, then Run during a quiet hour while watching.
4. Only then consider unblocking nothing: dnf stays blocked; the window is the way.

## Tests
Go: config validation matrix (relative path, symlink, world-writable, missing user), refuses server-supplied args, lock, timeout kill, detached survival, late result report idempotent. Node: command allow-list, device must report availability, permission, audit, client strip. Jest: card only when available, confirm dialog, status display. Manual on a scratch Linux VM before fedora.local.

## Decisions (Louis, 2026-12-07)
1. **Approval is host-configurable, default none.** The host's local config gets `require_approval: false` (default). If the host owner sets it true, the agent reports `maintenance_window_requires_approval` in its heartbeat and the BACKEND forces `requires_approval` on that device's window commands regardless of what the client sends. The approver must be a different employee than the requester and hold `execute.maintenance_window.enable`. Existing command approval fields (`requires_approval`, `approved_by` in agent_commands) are reused, no new mechanism.
2. **Scheduling is in scope now.** An admin can schedule a window for a device (permission `execute.maintenance_window.enable`). Design:
   - New table `scheduled_maintenance_runs` (id, agent_device_id, run_at, dry_run, status queued|dispatched|cancelled|done|failed, created_by, command_id, reason). Cancel allowed until dispatched.
   - A small tick in the existing scheduler service dispatches due rows by creating the normal `run_maintenance_window` command (so approval, audit, availability checks all apply identically). A missed tick (backend down at run time) dispatches late within a grace period (default 30 min) or is marked missed, never silently.
   - Scheduling a run auto-creates an alert-suppression window (existing `maintenance_windows`, which only mutes alerts and runs nothing) covering run_at to run_at + the host's declared timeout, with a reason naming the run, so planned downtime does not page anyone. Cancelling the run cancels that suppression window.
   - Scheduling also needs the device to report `maintenance_window_available` at schedule time AND at dispatch time (host config may have changed).
3. **Failures alert automatically.** A non-zero exit, a timeout, or a window that never reports back (missing result after timeout + grace) raises an alert on the device through the existing alert path (not suppressed by the run's own suppression window: failures must be seen).
4. **Dry-run is exposed as Preview.** Verified 2026-12-07 in scripts/fedora-host-update.sh: `--dry-run` runs the read-only discovery, prints the plan and pending counts from cached metadata, and exits 0 before any stop/update/restart. Other hosts declare their own `dry_run_args` (optional); the Preview button only appears if the host declared it. Guard test: keep a test asserting the wrapper's dry-run path exits before any mutating step.

## Resolved by judgement (2026-12-07, Louis delegated)
- **Grace period:** 30 minutes (a per-schedule override is out of scope). A run due while the backend was down is dispatched late only inside the grace period; after that it is marked `missed`, an alert is raised, and it is NOT retried automatically. Reason: a window stops services host-wide, so it must not fire unattended at a time nobody chose; a human reschedules it.
- **Single-approver hosts:** self-approval is never allowed. With `require_approval` on and no second eligible employee, the command simply waits for approval. The device's Maintenance window card shows a warning when fewer than two employees hold `execute.maintenance_window.enable`, so the host owner learns this before relying on it. The dashboard never turns approval off on the host's behalf (it is host-owned config).

## Build order (when approved)
1. Confirm result reporting: how agent commands report results and whether a late result for an old command id is accepted (first, because the detached-run design depends on it).
2. Agent: config validation, heartbeat facts, `run_maintenance_window` command, detached run + persisted result. Release and verify signatures.
3. Web: migration (device columns, scheduled runs table, permission), command allow-list and approval forcing, scheduler tick, alert-mute window creation, failure alerts, UI card, scheduling form. Release.
4. Host owner adds the `maintenance_window` block on fedora.local; Preview, then a supervised Run in a quiet hour; then a scheduled run.
