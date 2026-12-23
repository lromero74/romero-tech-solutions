# Production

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

## URLs & Login Paths

- Production app: https://romerotechsolutions.com
- Employee login: https://romerotechsolutions.com/employee  (singular — `/employees` falls through to 'home' in `src/utils/routing.ts`)
- Client login: https://romerotechsolutions.com/clogin

## Host & Operations Scripts (`scripts/`)

Canonical scripts for host operations, maintenance, and fleet supervision (symlinked in `~/bin/` on `fedora.local`):

- `scripts/fedora-host-update.sh`: Full system update orchestrator with live visual progress bar, box-by-box telemetry, SemVer tracking, and interrupt-safe database/service recovery.
- `scripts/rts-watchdog.sh`: Watchdog monitoring RTS API services, fail2ban jail state, and agent connectivity.
- `scripts/rts-agent-test-vms.sh`: Test harness for spinning up and testing RTS monitoring agent binaries in containerized test environments across Linux architectures.
- `scripts/host-dr-backup.sh`: Disaster-recovery backup of the host onto `/mnt/storage` (distroboxes, DB dumps, VMs, file trees, secrets); verified by `scripts/host-dr-restore.sh --dry-run`.
- `scripts/stop-boxes-gracefully.sh`: Graceful shutdown coordinator for all Distrobox containers and user services to prevent database corruption.
- `scripts/ssd-safety-scan.sh`: NVMe/SSD health inspection and wear monitoring.
- `scripts/btrfs-step1-summary.sh`: Btrfs filesystem status, subvolume usage, and balance reporting.
