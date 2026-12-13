#!/usr/bin/env bash
# stop-boxes-gracefully.sh — gracefully stop all distrobox-hosted apps,
# databases, boxes, Authentik containers, and VirtualBox VMs, then
# confirm it is safe to do a standard reboot or shutdown.
#
# After a reboot the enabled systemd --user services start their boxes
# again (distrobox enter / podman start in ExecStartPre). Exception by
# design: zenith-box runs in production on Lightsail, not here, so it
# is stopped and intentionally NOT restarted on this host.
# VirtualBox VMs are saved (savestate) and do NOT auto-start here
# (no autostart database configured) — start them manually after boot.
#
# Usage:
#   stop-boxes-gracefully.sh          # asks for confirmation first
#   stop-boxes-gracefully.sh --yes    # no confirmation prompt
#   stop-boxes-gracefully.sh --dry-run  # show what would happen, stop nothing
#
# Exit code 0 means every check passed and it is safe to reboot/shutdown.
# Exit code 1 means something is still running — do not reboot yet.

set -uo pipefail

DRY_RUN=0
ASSUME_YES=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --yes|-y)  ASSUME_YES=1 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

FAILURES=()
step() { echo; echo "==> $*"; }
ok()   { echo "  OK   $*"; }
warn() { echo "  WARN $*"; }
fail() { echo "  FAIL $*"; FAILURES+=("$*"); }

# Watchdog timers/services that would restart apps while we stop them.
WATCHDOG_TIMERS=(
  funder-finder-watchdog.timer meshcentral-watchdog.timer
  realestate-api-watchdog.timer rts-watchdog.timer
  worship-setlist-watchdog.timer zenithgrid-stack-watchdog.timer
  zenithgrid-container-guard.timer zenithgrid-watchdog.timer
  zenith-trader-watchdog.timer
)
# App services in distroboxes (databases are stopped separately, after apps).
# NOTE: zenithgrid-local.service removed 2026-12-07 (disabled, not running).
# zenithgrid-redis.service added (enabled + running in zenith-box).
APP_SERVICES=(
  familytree.service funder-finder.service meshcentral.service
  realestate-api.service road-plan.service rts.service rts-frontend.service
  worship-setlist.service zenithgrid-web.service
  zenithgrid-trader.service zenithgrid-stream-rs.service
  zenithgrid-rs.service zenithgrid-redis.service cloudflared.service
)
DB_SERVICES=(postgres.service rts-postgres.service zenithgrid-postgres.service)
DB_UNITS_JOURNAL=(postgres.service rts-postgres.service)

run() {
  if [ "$DRY_RUN" -eq 1 ]; then echo "  [dry-run] $*"; else echo "  \$ $*"; "$@"; fi
}
active() { systemctl --user is-active --quiet "$1" 2>/dev/null; }
enabled() { systemctl --user is-enabled --quiet "$1" 2>/dev/null; }

step "Preflight — what is running now"
# All running podman containers except Authentik's (handled via compose down).
# NOTE 2026-12-07: was grep '-box$', which missed fedora-builder/ubuntu-builder.
mapfile -t RUNNING_BOXES < <(podman ps --format '{{.Names}}' 2>/dev/null | grep -v -E '^authentik_' || true)
mapfile -t RUNNING_ALL < <(podman ps --format '{{.Names}}' 2>/dev/null || true)
if [ "${#RUNNING_ALL[@]}" -eq 0 ]; then ok "no containers running"; else
  printf '  container: %s\n' "${RUNNING_ALL[@]}"
fi
if command -v VBoxManage >/dev/null 2>&1; then
  mapfile -t PRE_VMS < <(VBoxManage list runningvms 2>/dev/null || true)
  if [ "${#PRE_VMS[@]}" -eq 0 ] || { [ "${#PRE_VMS[@]}" -eq 1 ] && [ -z "${PRE_VMS[0]}" ]; }; then
    ok "no VirtualBox VMs running"
  else
    printf '  vbox running: %s\n' "${PRE_VMS[@]}"
  fi
else
  warn "VBoxManage not found — VirtualBox check skipped"
fi

step "Preflight — what will come back after a reboot (enabled services)"
WILL_RETURN=()
for u in authentik.service familytree.service funder-finder.service \
         meshcentral.service postgres.service realestate-api.service \
         road-plan.service rts.service rts-frontend.service \
         rts-postgres.service worship-setlist.service cloudflared.service \
         zenithgrid-web.service zenithgrid-trader.service \
         zenithgrid-stream-rs.service zenithgrid-rs.service \
         zenithgrid-postgres.service zenithgrid-redis.service; do
  if enabled "$u"; then WILL_RETURN+=("$u"); fi
done
printf '  will start on boot: %s\n' "${WILL_RETURN[@]}"
# Zenith production runs on Lightsail; the local box is a leftover/dev copy.
ok "zenith-box is intentionally not auto-started here (production is on Lightsail)" 

if [ "$DRY_RUN" -eq 0 ] && [ "$ASSUME_YES" -eq 0 ]; then
  echo
  read -r -p "Stop all of the above gracefully now? [y/N] " reply
  case "$reply" in [yY][eE][sS]|[yY]) ;; *) echo "Aborted — nothing stopped."; exit 0 ;; esac
fi

step "1/6 Stopping watchdog timers (they restart apps while stopping)"
for t in "${WATCHDOG_TIMERS[@]}"; do
  if active "${t%.timer}.service" || systemctl --user is-active --quiet "$t" 2>/dev/null; then
    run systemctl --user stop "$t" "${t%.timer}.service" \
      && { [ "$DRY_RUN" -eq 1 ] && ok "would stop $t" || ok "stopped $t"; } || fail "could not stop $t"
  fi
done
[ "$DRY_RUN" -eq 1 ] && ok "[dry-run] watchdogs untouched" || ok "watchdogs stopped (timers stay enabled, so they return after reboot)"

step "2/6 Stopping app services (databases still up for clean app exit)"
for u in "${APP_SERVICES[@]}"; do
  if active "$u"; then
    if run systemctl --user stop "$u"; then [ "$DRY_RUN" -eq 1 ] && ok "would stop $u" || ok "stopped $u"; else fail "$u did not stop cleanly"; fi
  fi
done

step "3/6 Stopping databases and verifying clean shutdown"
STOP_MARK="$(date '+%Y-%m-%d %H:%M:%S')"
for u in "${DB_SERVICES[@]}"; do
  if active "$u"; then
    if run systemctl --user stop "$u"; then [ "$DRY_RUN" -eq 1 ] && ok "would stop $u" || ok "stopped $u"; else fail "$u did not stop cleanly"; fi
  fi
done
if [ "$DRY_RUN" -eq 0 ]; then
  for u in "${DB_UNITS_JOURNAL[@]}"; do
    if journalctl --user -u "$u" --since "$STOP_MARK" --no-pager 2>/dev/null \
         | grep -q "database system is shut down"; then
      ok "$u: PostgreSQL reported clean shutdown"
    elif active "$u"; then
      fail "$u still active after stop"
    else
      warn "$u: no clean-shutdown line in journal since stop (check: journalctl --user -u $u -n 50)"
    fi
  done
  # Zenith Postgres runs via pg_ctl inside its unit's ExecStop, not journald.
  active zenithgrid-postgres.service && fail "zenithgrid-postgres.service still active" || true
fi

step "4/6 Stopping Authentik, then every distrobox"
if active authentik.service; then
  if run systemctl --user stop authentik.service; then
    [ "$DRY_RUN" -eq 1 ] && ok "would stop authentik.service (podman-compose down)" || ok "stopped authentik.service (podman-compose down)"
  else
    fail "authentik.service did not stop cleanly"
  fi
fi
if [ "$DRY_RUN" -eq 0 ] && [ "${#RUNNING_BOXES[@]}" -gt 0 ]; then
  for box in "${RUNNING_BOXES[@]}"; do
    [ -n "$box" ] || continue
    if podman container exists "$box" 2>/dev/null && [ "$(podman inspect -f '{{.State.Running}}' "$box" 2>/dev/null)" = "true" ]; then
      if distrobox stop -Y "$box" >/dev/null 2>&1; then ok "stopped $box"; elif podman stop "$box" >/dev/null 2>&1; then ok "stopped $box (podman stop fallback)"; else fail "$box did not stop"; fi
    fi
  done
elif [ "$DRY_RUN" -eq 1 ]; then
  for box in "${RUNNING_BOXES[@]}"; do echo "  [dry-run] distrobox stop -Y $box"; done
fi

step "5/6 Saving VirtualBox VMs (savestate preserves running state)"
if ! command -v VBoxManage >/dev/null 2>&1; then
  warn "VBoxManage not found — skipping VirtualBox stop"
elif [ "$DRY_RUN" -eq 1 ]; then
  mapfile -t DRY_VMS < <(VBoxManage list runningvms 2>/dev/null || true)
  if [ "${#DRY_VMS[@]}" -eq 0 ] || { [ "${#DRY_VMS[@]}" -eq 1 ] && [ -z "${DRY_VMS[0]}" ]; }; then
    ok "[dry-run] no VirtualBox VMs running"
  else
    for line in "${DRY_VMS[@]}"; do
      uuid="$(sed -n 's/.*{\([^}]*\)}.*/\1/p' <<<"$line")"
      echo "  [dry-run] VBoxManage controlvm ${uuid:-$line} savestate"
    done
  fi
else
  mapfile -t RUNNING_VMS < <(VBoxManage list runningvms 2>/dev/null || true)
  if [ "${#RUNNING_VMS[@]}" -eq 0 ] || { [ "${#RUNNING_VMS[@]}" -eq 1 ] && [ -z "${RUNNING_VMS[0]}" ]; }; then
    ok "no VirtualBox VMs running"
  else
    for line in "${RUNNING_VMS[@]}"; do
      uuid="$(sed -n 's/.*{\([^}]*\)}.*/\1/p' <<<"$line")"
      [ -n "$uuid" ] || { fail "could not parse VM id from: $line"; continue; }
      if VBoxManage controlvm "$uuid" savestate >/dev/null 2>&1; then ok "saved $line"; else fail "$line did not save (savestate failed)"; fi
    done
  fi
fi

step "6/6 Verifying nothing is left running"
if [ "$DRY_RUN" -eq 1 ]; then
  echo "  [dry-run] skipped live verification"
else
  mapfile -t LEFT < <(podman ps --format '{{.Names}}' 2>/dev/null || true)
  # Filter out possible empty trailing line.
  LEFT=("${LEFT[@]}")
  if [ "${#LEFT[@]}" -eq 0 ] || { [ "${#LEFT[@]}" -eq 1 ] && [ -z "${LEFT[0]}" ]; }; then
    ok "podman ps is empty — all containers stopped"
  else
    fail "containers still running: ${LEFT[*]}"
  fi
  for u in "${APP_SERVICES[@]}" "${DB_SERVICES[@]}" authentik.service; do
    active "$u" && fail "service still active: $u"
  done
  if command -v VBoxManage >/dev/null 2>&1; then
    mapfile -t LEFT_VMS < <(VBoxManage list runningvms 2>/dev/null || true)
    if [ "${#LEFT_VMS[@]}" -eq 0 ] || { [ "${#LEFT_VMS[@]}" -eq 1 ] && [ -z "${LEFT_VMS[0]}" ]; }; then
      ok "no VirtualBox VMs running"
    else
      fail "VirtualBox VMs still running: ${LEFT_VMS[*]}"
    fi
  fi
  [ "${#FAILURES[@]}" -eq 0 ] && ok "all app and database services inactive"
  run sync && ok "filesystem synced (sync)"
fi

echo
if [ "$DRY_RUN" -eq 1 ]; then
  echo "DRY RUN complete — nothing was stopped."
  exit 0
elif [ "${#FAILURES[@]}" -eq 0 ]; then
  echo "============================================================"
  echo " CONFIRMED: all boxes, apps, databases, and VMs stopped cleanly."
  echo " It is now safe to reboot or shut down, e.g. systemctl reboot"
  echo " Enabled services will bring their boxes back on boot."
  echo " zenith-box stays stopped by design (production is on Lightsail)."
  echo " VirtualBox VMs were saved — start them manually after boot."
  echo "============================================================"
  exit 0
else
  echo "============================================================"
  echo " NOT SAFE TO REBOOT YET — ${#FAILURES[@]} problem(s):"
  printf '  - %s\n' "${FAILURES[@]}"
  echo " Fix these, re-run this script, and check for CONFIRMED."
  echo "============================================================"
  exit 1
fi
