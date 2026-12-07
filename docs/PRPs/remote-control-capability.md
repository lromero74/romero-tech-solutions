# PRP: Remote-control capability detection and unattended-access offerings

Status: PLANNED, not started. Requested by Louis 2026-12-07 after fedora.local (Wayland GNOME) hung on
"establishing connection" because the native path needs someone at the machine to approve a consent dialog.
Decision so far: write this plan first; no code yet.

## Context & goal
Staff (Louis) often control machines remotely. Which method works depends on the OS and display server, and
today the only way to find out is to start a session and wait for it to hang. Goal: the system knows, per
device, how it can be remote-controlled, tells staff before they start, and offers a safe path to unattended
access where the default method cannot provide it. Desktop and 375px mobile (staff dashboard rule).

## What already exists (verified 2026-12-07)
- Agent detects display server and compositor: `rts-monitoring-agent/internal/displayserver/`
  (`detect_linux.go`), reported on every heartbeat (`internal/heartbeat/heartbeat.go`); backend stores it in
  `agent_devices.display_server` (`backend/routes/agents/registration.js`, allow-listed values).
- Dashboard routing in `src/components/admin/AgentDashboard.tsx` `handleStartRemoteControl`: macOS and
  Linux+Wayland use the native path (`/api/remote-control/agents/:id/native/start`, agent helpers
  `screencast-live` / `screencast-mac-live`); everything else (Windows, Linux X11) uses the MeshCentral iframe.
- Permission: `manage.remote_control.enable`. Audit rows are written per session (`remoteControl.js`).
- GNOME Wayland ALWAYS shows an on-machine consent dialog for sessions with input forwarding; restore tokens
  only help view-only sessions (comment in `cmd/screencast-live/main.go`; agent currently uses
  `PersistModeNone`). The backend waits up to 240 s (agent heartbeat 60 s + up to 120 s for a human click).
  Result: an unattended Wayland GNOME machine can never be controlled through the native path.
- Fedora 44 ships `gnome-remote-desktop` (RDP). fedora.local has it installed but disabled, and Tailscale
  already running, so RDP over the tailnet is the practical unattended route there (guided setup given to
  Louis 2026-12-07; not yet confirmed working).
- MeshCentral currently lists 5 nodes (zorin-vm, Albondigas.lan, the dead AWS host, fedora, WinVM); the
  MacBooks are not enrolled in Mesh. Server reports fedora and WinVM as connected (2026-12-07).

## Field notes from the fedora.local setup (2026-12-07)
Steps for "GNOME Remote Desktop, user mode" that actually worked over SSH:
1. Self-signed cert + key under `~/.local/share` (key chmod 600).
2. `grdctl` run over plain SSH FAILS unless it can see the logged-in desktop session: export
   `XDG_RUNTIME_DIR=/run/user/<uid>` and `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/<uid>/bus` first.
3. `grdctl rdp set-tls-cert/set-tls-key`, `disable-view-only`, `enable`; the user unit
   `gnome-remote-desktop.service` becomes active and enabled; port 3389 listens on all interfaces.
4. `grdctl rdp set-credentials` is left to the human (RDP username/password, separate from the login password).
5. User mode only works while that user has a desktop session (not after a reboot until someone logs in);
   headless boot needs system mode (sudo). On Fedora the default zone also exposes 3389 to the LAN unless
   restricted to the Tailscale interface (needs sudo).
Not yet verified: whether the RDP connection prompts for consent on the machine (to confirm with the first real connect).
Any guided setup in this plan must include step 2 or it will fail the same way.

## Capability model (new)
Per device, computed server-side from reported facts (never trusted from the client beyond allow-listed enums):
- `unattended_full`: Windows with MeshAgent KVM; Linux X11 with MeshAgent. No on-machine prompt.
- `attended_only`: Linux Wayland GNOME/KDE native path; macOS native path (TCC prompt). Needs a person at
  the machine to approve each session.
- `view_only_unattended`: possible later for Wayland via restore token (no input). Not v1.
- `alternative_available`: an unattended alternative is configured and reachable (e.g. RDP over Tailscale).
- `unknown`: display server not reported yet or agent too old.
Derivation lives in ONE backend helper (grep first for an existing equivalent; none found yet) with a parity
test; the dashboard only displays it.

## Blueprint
### Phase 1 (smallest useful slice, no agent change)
- Backend: helper `getRemoteControlCapability(device)` + include it in the agents list/detail payloads.
- Dashboard: badge on each device (tooltip explains) and a confirmation before starting an `attended_only`
  session: "This machine will ask someone at it to approve. Nobody there? Use <alternative>." Also show the
  approval countdown ("waiting for approval on the machine, up to 2 minutes") instead of a bare spinner,
  and a clear timeout message, so a hang is never silent. Add translation keys only if client-visible (it is
  staff-only, so no).
- Tests: backend per-OS/display-server matrix; jest for badge and confirmation; 375px portrait/landscape check.

### Phase 2 (guided unattended alternatives, staff-initiated and audited)
- Agent reports (read-only) whether `gnome-remote-desktop` is installed/enabled and whether Tailscale is
  present and up, plus the tailnet address. New allow-listed heartbeat fields; no secrets ever reported.
- Dashboard "Set up unattended access" panel for attended-only Linux devices: shows the exact steps, the
  tailnet name/address, and a copy button. The agent NEVER installs a VPN, enables RDP, opens ports, or sets
  credentials on its own: it is a privileged service on customer machines. Any automated change would need an
  explicit staff action plus customer consent for customer-owned devices, a new permission key
  (`manage.remote_access_setup.enable`, granted to executive/manager via `role_permissions`), and an audit entry.
- Open: whether to ever automate (likely only for devices RTS itself owns).

### Phase 3 (optional)
- View-only unattended on Wayland via restore token (agent: store the portal token per user and pass
  `PersistModeKeep`; compositor-specific, test on GNOME and KDE).
- Enroll the Macs in MeshCentral or confirm the native macOS path is the intended one.
- Clean the stale MeshCentral node `ip-172-31-16-50.ec2.internal` (old AWS host).

## Validation gates
Backend `node --test` for the capability helper (matrix, unknown values, old agents); jest for UI; `tsc -p
tsconfig.app.json` per-file no new errors vs base; `npm run build`; browser pass on the local scratch copy at
375/667 and desktop; for Phase 2 Go tests in the agent repo, signed agent release per the existing process.

## Rollback
Phase 1 is display-only: roll forward with a fix commit. Phase 2 agent fields are additive and ignored by
older backends. No schema change needed in Phase 1; Phase 2 adds nullable columns via migration with rollback SQL.

## Open questions for Louis
1. Is the Phase 1 badge and pre-session warning enough for now, or do you want Phase 2 immediately?
2. For customer-owned machines, is a staff-guided setup (customer does the steps) acceptable, or do you want
   an agent-driven setup that the customer approves?
3. RDP over Tailscale for Linux Wayland: acceptable as the standard unattended answer, or should RTS look at a
   different tunnel offering (e.g. Cloudflare Access) for machines where Tailscale is not installed?
4. Should the Macs join MeshCentral, or stay on the native macOS path?
