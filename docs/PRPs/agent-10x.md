# Agent "10x better" plan

Written 2026-12-12 from an evidence audit of rts-monitoring-agent v1.38.0 and the RTS backend.

## What "better" means for RTS (the lens)

| Lens | What the user feels | RTS today |
|---|---|---|
| Speed | Click, it happens | Dashboard commands wait up to 30 s for the agent's poll timer |
| Trust | It is right, and says when it isn't | No "missed updates" alert; stale test rows clutter the device table; silent failures (MeshCentral framing broke for months unnoticed) |
| Fewer steps | One click to the goal | Remote control already does this; patching does not |
| Proactive | Finds problems before I do | Alerts exist; no prediction, no "do this about it" |
| Self-healing | Common problems fix themselves and report it | Not started |
| Clarity | One screen: are my clients OK? | Lots of data, no plain-English per-client health |
| Client value | The bill feels justified | No "what we did for you" report |
| Onboarding | Install in a minute | Per-OS installers; Arch x86_64 package missing for 1.38.0 |

Priority for a managed-IT product: **trust and self-healing first, speed second, client-facing reporting third.**

## Evidence (what the audit found, not guesses)

- Agent is lean: ~28 MB RSS, ~1 process launch per second. Only 4 live agents; ~15 other device rows are stale tests. Scale tuning is not worth doing.
- `go vet` clean, `go test ./...` green. Untested packages: winservice, winconsole, backup, browser (~780 lines).
- Files over 1,000 lines: updater.go 1,275, patches.go 1,164, commands.go 1,071, metrics.go 1,063.
- Command delivery is a 30 s poll (`internal/commands`), `GET /agents/:id/commands`.
- Device versions seen: 1.0.0 through 1.96.0 (old test rows) and 1.38.0 on the four live devices.

## Gaps and how each one closes

| # | Gap | Closed when | Status |
|---|---|---|---|
| 1 | 30 s command latency | `GET /commands?wait=N` long-poll (backend, 25 s cap, one waiter per agent, hung-up claims returned to pending) + agent client that long-polls without hot-looping on old backends, respects short API timeouts, stops promptly. Dashboard action reaches the agent in about 1 s, measured on prod. | Backend (9/9 tests, mutation-checked) and agent (race-tested, hot-loop test mutation-checked) released: web v1.125.0 and agent v1.39.0 (2026-12-13). Measured on prod 2026-12-12 22:35 PST: install_update delivered in 0.14 to 0.25 s on three 1.39.0 devices vs 5 to 30 s before (old 30 s poll) |
| 2 | Arch x86_64 package missing for 1.38.0 | cachyos-box build succeeds and the release lists the Arch package; signature verified | Builder fixed 2026-12-12 (container had died at startup with a bus error; recreated as stock Arch + base-devel, test package built). The Arch package itself ships with agent 1.39.0 |
| 3 | Nothing alerts when a device goes silent (the monitoring service had a TODO for it) | Device-offline alert: 30 min / 4 h (laptops 24 h / 72 h), auto-resolve, quiet in maintenance windows, staff on/off switch. Audit correction: the ~15 old rows are already inactive (hidden), and an "Update available" badge already exists, so only silence was missing | Released v1.126.0; first real alert fired for the MacBook Air 2026-12-12 23:55 PST (warning, 24 h laptop threshold) |
| 4 | Windows service/console code untested | Table-driven tests for winservice and winconsole behavior that can run off-Windows, plus a build-tag-aware check | Done 2026-12-13 (agent repo f1f375b): backup, browser, winconsole, winservice tested; the Windows-only tests compile and vet for Windows but have not been run on a Windows machine |
| 5 | Maintenance window built but off everywhere | Scheduling + failure alerts built, enabled on fedora.local under supervision, one real window run verified | Built as web v1.127.0 (migration 113); enabling on fedora.local is a supervised step by the host owner |
| 6 | Four 1,000+ line files | Split along existing seams, guard-first (characterization tests), byte-identical moves | Done 2026-12-13 (agent repo): updater/patches/commands split into same-package files (d6aed86, declaration hashes identical); metrics.go collectMetrics 605 -> 52 lines (af074d5) with recorded-output tests that also pass on the original code. Released in agent 1.40.0 |

## Release shape

- Gap 1 ships as web release (backend) first, then agent release; the backend change is backward compatible (old agents ignore `wait`).
- Each release follows the normal flow: changelog, three version files, gitleaks, tag, deploy script, verify on the running system.
- Verification for gap 1 on prod: time from dashboard command creation to `delivered_at` before vs after.

## Self-healing status

Slice A (manual service restart) and slice B (opt-in automatic restart of critical services) are released as web v1.128.0/v1.129.0 and agent 1.40.0; see docs/PRPs/service-recovery.md.

## Out of scope for now

Self-healing (now started), predictive alerts, per-client health summaries and client reports are the next theme after gaps 1 to 5. Scope them with Louis once the trust gaps (3, 5) are closed.

## Findings noted along the way

- fedora.local `/home` btrfs shows a lifetime corruption counter of 11,052. The last scrub (2026-11-14) found no errors and the kernel log shows no checksum failures this boot, so it looks historical, but it is worth a fresh scrub and a look at `ssd-safety-scan.sh` output when convenient.
