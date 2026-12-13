#!/bin/bash
# RTS watchdog: health-checks rts.service (:3001) and rts-frontend.service
# (:3005), both hosted in the shared `rts-box` distrobox container on
# fedora.local, alongside rts-postgres.service (RTS's own dedicated
# PostgreSQL 16, no HTTP surface to probe directly).
#
# Same root-cause class as the 2026-07-30 ZenithGrid incident (see that
# project's CLAUDE.md for the full write-up): a host `dnf update` reloading
# the live SELinux policy while a distrobox container is running can corrupt
# its runtime state (podman reports "running" while crun/distrobox can no
# longer enter it), and systemd's restart-storm protection then permanently
# gives up without self-healing. `rts.service`/`meshcentral.service`/
# `realestate-api.service` were all found silently broken this way on
# 2026-07-31 (discovered only because ZenithGrid's own watchdog prompted a
# full-fleet health audit) — this watchdog exists to bound that outage to
# roughly a minute or two instead of hours, matching ZenithGrid's.
#
# Escalation ladder (cheapest first):
#   1. Real HTTP health check on both endpoints (not systemd status — a
#      unit can report active/activating while the actual app is dead or an
#      orphaned pre-crash process is masking the real state).
#   2. Per-unit systemd restart for whichever endpoint is unhealthy.
#   3. If still unhealthy: recycle the SHARED container by fully stopping it
#      and starting it again (a plain in-place container restart does not
#      reliably resync this desync), independently verify it is actually
#      enterable, clear systemd's failed-state latch, and bring all three
#      units sharing the container back up together — rts-postgres first
#      (rts.service now correctly Requires= it; see the 2026-07-31 fix to
#      rts.service, which previously had a stale Requires=postgres.service
#      pointing at the unrelated shared postgres-box).
#
# Exit 0 when healthy (or successfully recovered). Exit 1 when still
# unhealthy after the full recovery attempt, so this surfaces in
# `systemctl --user --failed` for alerting.

set -u

BOX="rts-box"
BACKEND_UNIT="rts.service"
FRONTEND_UNIT="rts-frontend.service"
DB_UNIT="rts-postgres.service"
BACKEND_URL="http://127.0.0.1:3001/api/health"
FRONTEND_URL="http://127.0.0.1:3005"
LOCK="/tmp/rts-watchdog.lock"

exec 9>"$LOCK"
flock -n 9 || { echo "[rts-watchdog] another run in progress, skipping"; exit 0; }

log() { echo "[rts-watchdog] $*"; }

healthy() { curl -fsS --max-time 8 "$1" >/dev/null 2>&1; }
backend_ok() { healthy "$BACKEND_URL"; }
frontend_ok() { healthy "$FRONTEND_URL"; }
status_of() { backend_ok >/dev/null 2>&1 && echo -n "backend=ok " || echo -n "backend=DOWN "; frontend_ok >/dev/null 2>&1 && echo "frontend=ok" || echo "frontend=DOWN"; }

if backend_ok && frontend_ok; then
  exit 0
fi

log "unhealthy ($(status_of)) — trying per-unit restart"
backend_ok || systemctl --user restart "$BACKEND_UNIT" || true
frontend_ok || systemctl --user restart "$FRONTEND_UNIT" || true
sleep 8

if backend_ok && frontend_ok; then
  log "recovered via per-unit restart"
  exit 0
fi

log "still unhealthy ($(status_of)) — recycling shared container '$BOX'"
systemctl --user stop "$FRONTEND_UNIT" "$BACKEND_UNIT" "$DB_UNIT" || true
# Podman may report "running" while crun cannot exec — stop+start resyncs;
# a plain restart does not reliably fix this.
podman stop "$BOX" >/dev/null 2>&1 || true
sleep 2
if ! podman start "$BOX" >/dev/null 2>&1; then
  log "podman start $BOX failed"
  exit 1
fi
sleep 3

if ! distrobox enter --name "$BOX" -- /bin/true >/dev/null 2>&1; then
  log "distrobox enter $BOX still failing after recycle"
  exit 1
fi

systemctl --user reset-failed "$DB_UNIT" "$BACKEND_UNIT" "$FRONTEND_UNIT" 2>/dev/null || true
systemctl --user start "$DB_UNIT" "$BACKEND_UNIT" "$FRONTEND_UNIT" || true
sleep 12

if backend_ok && frontend_ok; then
  log "recovered via container recycle + restart"
  exit 0
fi

log "still unhealthy after full recovery attempt ($(status_of))"
exit 1
