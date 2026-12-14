# Service recovery (agent 10x, theme 2: self-healing)

Written 2026-12-12. Slice A then slice B. Slice C (plain-English "what we did" feed) is a later read-only follow-up.

## Status (2026-12-13)
- Slice A: released as web v1.128.0 + agent 1.40.0 (migration 114). Verified on WinVM: BITS stopped -> running in about 11 s from the dashboard, audit rows written, command delivered 0.2 s after the click. Linux/Mac execution paths are tested only with fakes.
- Slice B: released as web v1.129.0 (migration 115), no agent change. DECISION (Louis, 2026-12-13): the SERVER decides, not the agent (no agent config channel needed, switch effective at once, budget in the database, one audited pipeline). A 60 s sweep reads each opted-in device's latest metrics, tracks `service_recovery_state`, and queues an ordinary `restart_service` command. Needs BOTH `service_restart_enabled` and `auto_restart_enabled`; automatic commands are attributed to `auto_restart_enabled_by` (the employee who switched it on). Alerts: attempt = warning, failed attempt = critical (the alert pipeline never stores `info`, so success is an audit row `service_auto_restart.outcome` and resolves the attempt alert). Dormant: switch off on every device; never enabled on fedora.local.
- SQL of the sweep was prepared against the production schema inside a rolled-back transaction; the sweep itself has only run against injected fakes (49 tests, mutation-checked) and empty on prod.
- KNOWN GAP (found 2026-12-13): "critical" is assigned by the agent. Linux: only a unit in state `failed` is critical (a cleanly stopped one is `warning`). Windows: a cleanly `stopped` service is `warning`; only other bad states are `critical`. macOS: only a few com.apple.* daemons. So slice B today acts on crashed (failed) Linux units, mostly cron and rsyslog (sshd and systemd-* are on the agent refuse list), and almost never on Windows. Stopping a service on WinVM does NOT trigger it. Proposed fix (needs a decision): also treat a stopped service that is set to auto-start (`enabled` true) as unexpectedly down; demand-start services such as BITS and Windows Update would stay excluded.
- Slice B verified on WinVM 2026-12-13 (v1.130.0): BITS set to auto-start and stopped; sweep saw it at 21:14:41, queued the restart at 21:19:41 (5 min), agent restarted it in 11 s, outcome audit + alert resolved on the next sweep. Failure path NOT verified on a real device. Found: some auto-start services stop themselves when idle (BITS stopped again 6 min later; WMI behaves similarly), so a flap guard was added in v1.131.0 (migration 116): at most 2 successful automatic restarts per service per 24 h, then one critical 'keeps stopping' alert and auto-restart paused for that service until the window passes. The paused alert is not auto-resolved (staff resolve it). WinVM switches were turned back off after the test.
- Next: slice C (plain-English "what we did" feed from the audit rows); decide the severity rule above before enabling slice B anywhere.

## Evidence
- The agent reports each monitored service (`internal/services`: name, status running/stopped/failed, severity, enabled, restart_count) but no command can act on one. Command types today: ping, run_script, get_system_info, restart_agent, update_packages, reboot_host, refresh_patches, install_update, cancel_reboot, upgrade_distro, remote control (wayland/macos), security_action, run_maintenance_window.
- Precedent for safe actions: `security_action` sends a capability + action enum; the agent maps it to a fixed command (`buildSecurityActionCmd`). The server never sends a command line. Same shape here.
- Backend authorization of command types is tested in `backend/routes/agents/commandsAuthorization.test.js`; a new type must be added there.

## Slice A: restart_service command
- Payload: `{ service: "<name exactly as the agent reported it>" }`. The agent restarts it only if the name is in its own current monitored list (`services.CheckServices()`), re-read at execution time. Unknown name: fail, no action. No shell string building: exec with argv (systemctl restart, launchctl kickstart, Windows service stop/start via the existing winservice package).
- Result: status before, status after (polled up to 30 s), message. Never reports success unless status after is running.
- Refuse by default for the agent's own service and for critical host services (sshd, networking, the agent itself: use restart_agent).
- Backend: new permission `execute.service_restart.enable` (migration; granted to executive explicitly, per CLAUDE.md), per-device switch `service_restart_enabled` default false, audit row per command (who, device, service, before/after). Reuse the command long-poll pipeline.
- Frontend: Restart button on stopped/failed services in the device page, only when permission and device switch allow; confirm dialog naming device and service; result toast. No free-text input anywhere (service name comes from the reported list). 375px check.

## Slice B: safe auto-restart
- Opt-in per device (`auto_restart_enabled`, default false; stays off for fedora.local).
- Agent side: a monitored service with severity critical that stays failed/stopped for 5 consecutive minutes is restarted once; at most one attempt per service per hour; two failed attempts stop attempts until it is seen running again. State kept in memory plus a small file so an agent restart does not reset the budget.
- Each attempt reports back as an event and raises an alert (success: info; failure: critical). Never loops, never touches services outside the monitored list, skipped during an active maintenance window.
- Server: stores events, shows them in the device activity list, feeds slice C later.

## Build order (each step shippable and reviewed by me)
1. Agent: restart_service executor with injected exec seam, table-driven tests incl. unknown name, allowlist, timeout, after-status false-success guard (mutation-checked). Agent release.
2. Backend: permission migration, device switch, command type authorization + tests, audit. Web release.
3. Frontend: button + confirm + tests. Web release.
4. Verify on WinVM (Windows service) and on a throwaway Linux service, never on production services.
5. Slice B agent loop with fake clock tests; then backend events/alerts; then enable on one non-production device.

## Rollback
Roll forward only. The device switches default off, so shipping the code changes nothing until enabled.

## Open questions (defaults chosen)
- Which services count as critical for B: default = severity critical already assigned by the agent.
- Mac: launchctl kickstart -k on system domain needs root; the agent already runs privileged, verify on the Mac before claiming support.
