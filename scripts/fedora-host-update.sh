#!/bin/bash
# fedora.local host-update wrapper — the sanctioned way to run `dnf update` here.
#
# This is NOT a ZenithGrid script. It covers every container-backed workload on
# the host: the ZenithGrid stack, Coastly (realestate-api), RTS, MeshCentral,
# funder-finder, road-plan, familytree, worship-setlist, postgres-box,
# SaltaVidas (auto-deploy), authentik, and the plain dev boxes.
#
# Why a wrapper at all: a host dnf update reloads the SELinux policy and can
# desync podman/crun for every running container. `podman ps` keeps saying "Up"
# while crun says "not running"; `podman exec` fails, units that run their
# process through `podman exec` restart-loop, and a database container can come
# back as an orphan that answers "the database system is in recovery mode".
# On 2026-11-26 that broke 8 of 14 distrobox containers and left Coastly's API
# restart-looping for 15 hours.
#
# So this runs a real maintenance window:
#   1. stop every container-backed user timer (so watchdogs/backups/auto-deploy
#      do not fight the window),
#   2. stop every container-backed service (databases last),
#   3. stop every distrobox container,
#   4. `sudo dnf update -y`,
#   5. start the containers back, verify each with `podman exec /bin/true`, and
#      recycle (stop + start) any the update desynced,
#   6. upgrade the packages INSIDE every container with `distrobox-upgrade`
#      (dnf on Fedora, apt on Ubuntu, pacman on Arch — one per box, failures
#      reported without stopping the others),
#   7. verify the containers again, start the services that were running, wait
#      for them to be active, restore the timers, health-gate the ZenithGrid
#      and Authentik endpoints, and report.
#
# The restore half always runs, even if the update fails: a failed update must
# never leave the host with everything stopped.
#
# Run as your normal user (NOT via sudo): it needs `systemctl --user` and
# `podman`, and escalates only the dnf call itself.
#
# Usage:
#   ~/bin/fedora-host-update.sh              # full maintenance window
#   ~/bin/fedora-host-update.sh --verify-only  # no dnf, nothing stopped:
#                                              #   just check + repair containers
#   ~/bin/fedora-host-update.sh --restore      # restore/start all enabled services
#   ~/bin/fedora-host-update.sh --dry-run      # print the plan plus pending
#                                              #   update counts (host + each
#                                              #   box, cached metadata), change nothing
#   ~/bin/fedora-host-update.sh --skip-container-updates
#                                              # host dnf only, leave the
#                                              #   packages inside the boxes alone
#   ~/bin/fedora-host-update.sh --language-packages
#                                              # OPT-IN, full mode only: after the
#                                              #   container upgrades, also upgrade
#                                              #   outdated GLOBAL npm packages and
#                                              #   outdated pip packages (host python3,
#                                              #   `pip --user`) and print before/after
#                                              #   counts. The user-level stage never
#                                              #   uses sudo. A second, narrow
#                                              #   ROOT-OWNED stage then runs `sudo
#                                              #   npm update -g -- <pkg>` only for
#                                              #   global npm packages in a prefix
#                                              #   the user cannot write, and `sudo
#                                              #   python3 -m pip install --upgrade
#                                              #   -- <pkg>` only for pip packages
#                                              #   installed under /usr/local that
#                                              #   are neither dnf-owned nor shadow a
#                                              #   dnf python3dist package. Names
#                                              #   are validated first. pip packages in
#                                              #   system (dnf-managed) locations are
#                                              #   reported and left to dnf. Never
#                                              #   --break-system-packages (an
#                                              #   externally-managed pip is skipped).
#                                              #   Per-container npm/pip is NOT covered.
#   ~/bin/fedora-host-update.sh --version      # print version number
set -euo pipefail

VERSION="1.5.0"

if [[ $EUID -eq 0 ]]; then
    echo "ERROR: do not run this with sudo." >&2
    echo "Run it as your normal user: ~/bin/fedora-host-update.sh" >&2
    echo "It escalates only the dnf call itself." >&2
    exit 2
fi

MODE=full
SKIP_CONTAINER_UPDATES=0
LANGUAGE_PACKAGES=0
for arg in "$@"; do
    case "$arg" in
        --verify-only) MODE=verify ;;
        --restore|--repair) MODE=restore ;;
        --dry-run)     MODE=dry ;;
        --skip-container-updates) SKIP_CONTAINER_UPDATES=1 ;;
        --language-packages) LANGUAGE_PACKAGES=1 ;;
        -v|--version)
            echo "fedora-host-update v${VERSION}"
            exit 0
            ;;
        -h|--help)
            echo "fedora-host-update v${VERSION}"
            echo
            awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
            exit 0
            ;;
        *)
            echo "ERROR: unknown argument: $arg" >&2
            echo "Try --help." >&2
            exit 2
            ;;
    esac
done

EXEC_TIMEOUT=25
UNIT_WAIT_SECONDS=60
problems=0
window_open=0
restored=0
CURRENT_UPGRADE_PID=""
CURRENT_UPGRADE_BOX=""

# ---------------------------------------------------------------- discovery --

units=()
boxes=()
timers=()
active_units=()
running_boxes=()
active_timers=()

discover() {
    local f name
    for f in "$HOME"/.config/systemd/user/*.service; do
        [[ -e "$f" ]] || continue
        # Matches podman exec/run/start, distrobox enter, and podman-compose (e.g. authentik)
        grep -qE '(podman exec|distrobox enter|podman start |podman run|podman-compose)' "$f" || continue
        name=$(basename "$f" .service)
        units+=("$name")
    done

    # All known distrobox containers (including stopped)
    while read -r name; do
        [[ -z "$name" ]] && continue
        boxes+=("$name")
    done < <(podman ps -a --filter label=manager=distrobox --format '{{.Names}}')

    # Currently running distrobox containers
    while read -r name; do
        [[ -z "$name" ]] && continue
        running_boxes+=("$name")
    done < <(podman ps --filter label=manager=distrobox --format '{{.Names}}')

    while read -r name; do
        [[ -z "$name" ]] && continue
        timers+=("$name")
    done < <(systemctl --user list-timers --all --no-pager --no-legend 2>/dev/null \
             | awk '{for (i = 1; i <= NF; i++) if ($i ~ /\.timer$/) print $i}' | sort -u)

    local u t
    for u in "${units[@]}"; do
        systemctl --user is-active --quiet "$u" && active_units+=("$u")
    done
    for t in "${timers[@]}"; do
        systemctl --user is-active --quiet "$t" && active_timers+=("$t")
    done
}

# ------------------------------------------------------------------ helpers --

box_ok() {
    timeout "$EXEC_TIMEOUT" podman exec "$1" /bin/true >/dev/null 2>&1
}

# Progress bar rendering using pure bash built-ins: render_bar current total width
render_bar() {
    local cur=$1 tot=$2 width=${3:-15}
    if (( tot <= 0 )); then tot=1; fi
    local pct=$(( cur * 100 / tot ))
    local filled=$(( cur * width / tot ))
    local empty=$(( width - filled ))
    local bar=""
    if (( filled > 0 )); then
        printf -v bar '%*s' "$filled" ''
        bar="${bar// /=}"
        if (( empty > 0 )); then
            bar="${bar%?}>"
        fi
    fi
    local spaces=""
    if (( empty > 0 )); then
        printf -v spaces '%*s' "$empty" ''
        spaces="${spaces// /-}"
    fi
    printf "[%s%s] (%3d%%)" "$bar" "$spaces" "$pct"
}

# Sanitize single log line for terminal activity display
clean_log_line() {
    local line="$1"
    line=$(printf "%s" "$line" | sed "s/\x1b\[[0-9;]*[a-zA-Z]//g" | tr -d "\r" | tr "\n" " " | sed "s/^[[:space:]]*//;s/[[:space:]]*$//")
    if ((${#line} > 42)); then
        line="${line:0:39}..."
    fi
    printf "%s" "$line"
}

# A container whose app runs as a long-lived `podman exec` (every unit here
# does) makes `podman stop` exit 125 with "has active exec sessions, refusing
# to clean up: container state improper". The container still stops; only the
# cleanup is refused. A crun-desynced container behaves the same way. So
# success means "it is no longer running", not "exit code 0".
stop_box() {
    local name=$1 _ status
    for _ in 1 2 3 4 5; do
        if timeout 90 podman stop -t 15 "$name" >/dev/null 2>&1; then
            return 0
        fi
        status=$(podman inspect -f '{{.State.Status}}' "$name" 2>/dev/null || echo missing)
        if [[ "$status" != "running" ]]; then
            return 0
        fi
        sleep 3
    done
    echo "  WARNING: $name is still running" >&2
    return 1
}

start_box() {
    timeout 180 podman start "$1" >/dev/null 2>&1 || true
}

# Units run their process through `podman exec`, so their exec sessions are
# still winding down right after `systemctl --user stop`. Let them go first.
wait_exec_drain() {
    local name=$1 _
    for _ in $(seq 1 10); do
        pgrep -f -- "podman exec.*${name}" >/dev/null 2>&1 || return 0
        sleep 2
    done
    return 0
}

heal_box() {
    local name=$1 _
    echo "  recycling $name (podman stop + podman start)..."
    wait_exec_drain "$name"
    stop_box "$name" || true
    start_box "$name"
    for _ in $(seq 1 12); do
        if box_ok "$name"; then
            echo "  repaired: $name"
            return 0
        fi
        sleep 5
    done
    echo "  STILL BROKEN: $name" >&2
    return 1
}

verify_boxes() {
    local name i ok total=${#running_boxes[@]} idx=0
    for name in "${running_boxes[@]}"; do
        idx=$((idx + 1))
        ok=0
        for i in 1 2 3; do
            if box_ok "$name"; then
                ok=1
                break
            fi
            sleep 2
        done
        if [[ $ok -eq 1 ]]; then
            printf '  [%2d/%2d] OK      %-18s\n' "$idx" "$total" "$name"
        else
            printf '  [%2d/%2d] BROKEN  %-18s\n' "$idx" "$total" "$name"
            heal_box "$name" || problems=$((problems + 1))
        fi
    done
}

# Databases go down last and come up first; everything else the other way.
is_db_unit() {
    case "$1" in
        *postgres*|*redis*|*valkey*|*db*) return 0 ;;
        *) return 1 ;;
    esac
}

stop_services() {
    local u
    # Stop application services first
    for u in "${active_units[@]}"; do
        is_db_unit "$u" && continue
        systemctl --user stop "$u" 2>/dev/null || true
    done
    # Stop database services last
    for u in "${active_units[@]}"; do
        is_db_unit "$u" || continue
        systemctl --user stop "$u" 2>/dev/null || true
    done
}

start_services() {
    local target_units=("${active_units[@]}")
    # Safety fallback: if active_units is empty, restore all enabled container-backed services
    if [[ ${#target_units[@]} -eq 0 ]]; then
        for u in "${units[@]}"; do
            systemctl --user is-enabled --quiet "$u" 2>/dev/null && target_units+=("$u")
        done
    fi

    local u _
    # 1. Start database units first
    for u in "${target_units[@]}"; do
        is_db_unit "$u" || continue
        systemctl --user start "$u" 2>/dev/null || true
    done

    # 2. Wait up to 15s for database units to become active before starting dependent apps
    for u in "${target_units[@]}"; do
        is_db_unit "$u" || continue
        for _ in $(seq 1 15); do
            systemctl --user is-active --quiet "$u" 2>/dev/null && break
            sleep 1
        done
    done
    sleep 2

    # 3. Start dependent application services
    for u in "${target_units[@]}"; do
        is_db_unit "$u" && continue
        systemctl --user start "$u" 2>/dev/null || true
    done

    # 4. Wait for them to settle, then report anything that is not running.
    for _ in $(seq 1 "$UNIT_WAIT_SECONDS"); do
        local pending=0
        for u in "${target_units[@]}"; do
            case "$(systemctl --user is-active "$u" 2>/dev/null)" in
                active) ;;
                *) pending=$((pending + 1)) ;;
            esac
        done
        [[ $pending -eq 0 ]] && break
        sleep 1
    done
    for u in "${target_units[@]}"; do
        local state
        state=$(systemctl --user is-active "$u" 2>/dev/null || true)
        if [[ "$state" != "active" ]]; then
            echo "  NOT ACTIVE: $u ($state)" >&2
            problems=$((problems + 1))
        fi
    done
}

restore_timers() {
    local target_timers=("${active_timers[@]}")
    if [[ ${#target_timers[@]} -eq 0 ]]; then
        for t in "${timers[@]}"; do
            systemctl --user is-enabled --quiet "$t" 2>/dev/null && target_timers+=("$t")
        done
    fi
    local t
    for t in "${target_timers[@]}"; do
        systemctl --user start "$t" 2>/dev/null || true
    done
}

health_gate() {
    local web=000 trader=000 auth=000 _ i
    printf "  Waiting for service health (ZenithGrid & Authentik)..."
    for i in $(seq 1 40); do
        web=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
            http://127.0.0.1:8100/api/health || echo 000)
        trader=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
            http://127.0.0.1:8101/api/health || echo 000)
        auth=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
            http://127.0.0.1:9000/-/health/live/ 2>/dev/null || echo 000)
        [[ "$web" == 200 && "$trader" == 200 && ("$auth" == 200 || "$auth" == 000) ]] && break
        printf "."
        sleep 5
    done
    echo
    echo "  Health endpoints: zenith-web=$web zenith-trader=$trader authentik=$auth"
    if [[ "$web" != 200 || "$trader" != 200 ]]; then
        problems=$((problems + 1))
    fi
    if [[ "$auth" != 200 && "$auth" != 000 ]]; then
        problems=$((problems + 1))
    fi
}

# MeshCentral runs in the mesh-box distrobox behind a Cloudflare tunnel. "Unit is active" is not
# enough: on 2026-12-12 a restart left the OLD process on 4433 and started the NEW one on 4435
# (tunnel kept serving the old config), and a package upgrade silently changed how framing and
# session cookies behave. So check what users actually get, and count ONE problem if any is off.
mesh_gate() {
    local unit="$HOME/.config/systemd/user/meshcentral.service"
    [[ -f "$unit" ]] || return 0
    local url=${MESH_URL:-https://mesh.romerotechsolutions.com/} i ports="" headers="" issues=()
    printf "  Checking MeshCentral..."
    if ! systemctl --user is-active --quiet meshcentral; then
        echo
        echo "  MeshCentral: unit is not running"
        problems=$((problems + 1))
        return 0
    fi
    for i in $(seq 1 30); do
        ports=$(distrobox enter mesh-box -- ss -H -ltn 2>/dev/null || true)
        headers=$(curl -s -I --max-time 8 "$url" 2>/dev/null | tr -d '\r' || true)
        if grep -qE ':4433([[:space:]]|$)' <<<"$ports" && grep -qE '^HTTP/[0-9.]+ 200' <<<"$headers"; then
            break
        fi
        printf "."
        sleep 2
    done
    echo
    grep -qE ':4433([[:space:]]|$)' <<<"$ports" || issues+=("nothing is listening on 4433")
    grep -qE ':4435([[:space:]]|$)' <<<"$ports" && issues+=("a second instance is listening on 4435: the old process was left running (stop the unit, kill the old node processes inside mesh-box, start again)")
    grep -qi '^x-frame-options:' <<<"$headers" && issues+=("X-Frame-Options is set, so the remote-control viewer cannot be embedded (config settings.allowedFramingOrigins)")
    grep -qi '^content-security-policy:.*frame-ancestors' <<<"$headers" || issues+=("no frame-ancestors policy in the response (config settings.allowedFramingOrigins)")
    if grep -i '^set-cookie:' <<<"$headers" | grep -i 'samesite=none' | grep -viq 'secure'; then
        issues+=("session cookie is SameSite=None without Secure, browsers drop it (config settings.sessionSameSite should be lax)")
    fi
    if [[ ${#issues[@]} -eq 0 ]]; then
        echo "  MeshCentral: one instance on 4433, framing allowed for our site, session cookie accepted by browsers"
    else
        local msg
        for msg in "${issues[@]}"; do echo "  MeshCentral PROBLEM: $msg"; done
        problems=$((problems + 1))
    fi
}

bring_boxes_up() {
    local name i=0 total=${#running_boxes[@]}
    for name in "${running_boxes[@]}"; do
        i=$((i + 1))
        printf '  [%2d/%2d] Starting %-18s ' "$i" "$total" "$name"
        start_box "$name"
        echo "started"
    done
    sleep 3
    verify_boxes
}

# distrobox-upgrade runs the box's own package manager in upgrade mode:
#   Fedora  -> microdnf upgrade -y      (in-release, no release bump)
#   Ubuntu  -> apt-get dist-upgrade -y  (in-release, dependency-resolving)
#   Arch    -> pacman -S -u --noconfirm (rolling, in place)
# Each box is independent: one failure is reported and the rest continue.
# Interactive terminals receive a live progress bar with elapsed time & active status.
upgrade_containers() {
    local name logdir log rc total=${#running_boxes[@]} idx=0
    local start_sec elapsed activity raw_line pid msg
    logdir=$(mktemp -d "${TMPDIR:-/tmp}/fedora-host-update.XXXXXX")
    local is_tty=0
    [[ -t 1 ]] && is_tty=1

    for name in "${running_boxes[@]}"; do
        idx=$((idx + 1))
        log="$logdir/$name.log"
        touch "$log"
        start_sec=$SECONDS

        timeout 1800 distrobox-upgrade "$name" >"$log" 2>&1 &
        pid=$!
        CURRENT_UPGRADE_PID=$pid
        CURRENT_UPGRADE_BOX=$name

        if [[ $is_tty -eq 1 ]]; then
            while kill -0 "$pid" 2>/dev/null; do
                elapsed=$(( SECONDS - start_sec ))
                raw_line=$(tail -n 1 "$log" 2>/dev/null || true)
                activity=$(clean_log_line "$raw_line")
                [[ -z "$activity" ]] && activity="starting package upgrade..."
                printf '\r  %s [%2d/%2d] %-18s | %-42s (%ds)\033[K' \
                    "$(render_bar $((idx - 1)) "$total" 15)" "$idx" "$total" "$name" "$activity" "$elapsed"
                sleep 0.8
            done
        else
            printf '  [%2d/%2d] Upgrading %-18s ...\n' "$idx" "$total" "$name"
            while kill -0 "$pid" 2>/dev/null; do
                sleep 15
                if kill -0 "$pid" 2>/dev/null; then
                    elapsed=$(( SECONDS - start_sec ))
                    raw_line=$(tail -n 1 "$log" 2>/dev/null || true)
                    activity=$(clean_log_line "$raw_line")
                    [[ -n "$activity" ]] && printf '         ... %-18s | %s (%ds)\n' "$name" "$activity" "$elapsed"
                fi
            done
        fi

        wait "$pid" 2>/dev/null && rc=0 || rc=$?
        CURRENT_UPGRADE_PID=""
        CURRENT_UPGRADE_BOX=""
        elapsed=$(( SECONDS - start_sec ))

        if [[ $rc -eq 0 ]]; then
            if [[ $is_tty -eq 1 ]]; then
                printf '\r  [✓] [%2d/%2d] %-18s upgraded (%ds)\033[K\n' "$idx" "$total" "$name" "$elapsed"
            else
                printf '  [✓] [%2d/%2d] %-18s upgraded (%ds)\n' "$idx" "$total" "$name" "$elapsed"
            fi
        else
            if [[ $rc -eq 124 ]]; then
                msg="TIMEOUT after 30m"
            else
                msg="FAILED (exit $rc)"
            fi
            if [[ $is_tty -eq 1 ]]; then
                printf '\r  [✗] [%2d/%2d] %-18s %s (%ds)\033[K\n' "$idx" "$total" "$name" "$msg" "$elapsed"
            else
                printf '  [✗] [%2d/%2d] %-18s %s (%ds)\n' "$idx" "$total" "$name" "$msg" "$elapsed"
            fi
            problems=$((problems + 1))
            echo "    log: $log" >&2
            tail -5 "$log" | sed 's/^/    /' >&2
        fi
    done

    printf '\n  %s [%2d/%2d] Container package upgrades finished (%d problem(s))\n' \
        "$(render_bar "$total" "$total" 15)" "$total" "$total" "$problems"
    echo "  full logs: $logdir"
}

# ----------------------------------------------------- language packages --
# OPT-IN (--language-packages). Host user-level only: global npm packages and
# pip packages for the host python3. The user-level stage never uses sudo; the
# narrow root-owned stage (lp_root_stage) is the only sudo use. Never
# --break-system-packages. One package failing never stops the rest.
# Per-container npm/pip is not touched.

# Prints one outdated global npm package name per line. Returns non-zero if the
# listing could not be parsed (so "unknown" is never reported as 0).
lp_npm_outdated() {
    local raw
    # `npm outdated` exits 1 when anything is outdated, so ignore its status.
    raw=$(npm outdated -g --json 2>/dev/null || true)
    printf '%s' "$raw" | node -e '
let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
  try { const o = JSON.parse(s.trim() || "{}"); console.log(Object.keys(o).join("\n")); }
  catch (e) { process.exit(3); }
});'
}

# Prints "name current latest" per outdated pip package. Non-zero on failure.
lp_pip_outdated() {
    local raw
    raw=$(python3 -m pip list --outdated --format=json 2>/dev/null) || return 1
    printf '%s' "$raw" | python3 -c '
import json, sys
for p in json.load(sys.stdin):
    print(p["name"], p.get("version", "?"), p.get("latest_version", "?"))
' 2>/dev/null
}

lp_count() { # lp_count "<newline list>" -> number
    printf '%s' "$1" | awk 'NF{c++} END{print c+0}'
}

# ---- root-owned stage helpers ----
# Same strict name regexes the monitoring agent uses.
lp_valid_npm_name() { [[ "$1" =~ ^(@[A-Za-z0-9][A-Za-z0-9._-]*/)?[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; }
lp_valid_pip_name() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; }

# PEP 503 normalisation: lowercase, runs of [-_.] -> '-'.
lp_norm_pip_name() {
    printf '%s' "$1" | tr 'A-Z' 'a-z' | sed -E 's/[-_.]+/-/g'
}

# Reads `pip show` output on stdin, prints its Location (shared by both stages).
lp_pip_location() {
    awk '/^Location: / && !found {sub(/^Location: /,""); print; found=1}'
}

# True if a pip Location is a system (rpm/dnf-managed or /usr/local) path.
lp_system_location() {
    case "$1" in
        /usr/lib/*|/usr/lib64/*|/usr/local/*) return 0 ;;
        *) return 1 ;;
    esac
}

lp_externally_managed() {
    python3 -c 'import os, sys, sysconfig
sys.exit(0 if os.path.exists(os.path.join(sysconfig.get_path("stdlib"), "EXTERNALLY-MANAGED")) else 1)'
}

# Narrow, opt-in ROOT-OWNED stage: fixes what the user-level stage cannot
# (root-owned npm prefix; pip packages root installed under /usr/local).
# Failures never stop the rest and never abort the script.
lp_root_stage() {
    local list n_before n_after p cur latest out up skipped failed root loc first
    echo
    echo "=== Language packages: root-owned stage (sudo, narrow) ==="
    if ! command -v sudo >/dev/null 2>&1; then
        echo "root-owned: sudo not available - skipped."
        return 0
    fi
    up=0; skipped=0; failed=0

    # ---- npm: only packages whose install dir the user cannot write ----
    if command -v npm >/dev/null 2>&1 && command -v node >/dev/null 2>&1 \
        && root=$(npm root -g 2>/dev/null) && [[ -n "$root" ]] \
        && list=$(lp_npm_outdated); then
        n_before=$(lp_count "$list")
        echo "npm root-owned stage: outdated BEFORE: $n_before"
        while read -r p; do
            [[ -z "$p" ]] && continue
            if ! lp_valid_npm_name "$p"; then
                echo "  [SKIP] npm invalid package name: $p" >&2
                skipped=$((skipped + 1)); continue
            fi
            [[ -w "$root/$p" ]] && continue   # user-writable: the user-level stage owns it
            if out=$(sudo npm update -g -- "$p" 2>&1); then
                echo "  [OK]   npm (root) updated: $p"
                up=$((up + 1))
            else
                echo "  [FAIL] sudo npm update -g -- $p" >&2
                printf '%s\n' "$out" | tail -3 | sed 's/^/         /' >&2
                failed=$((failed + 1))
            fi
        done <<< "$list"
        list=$(lp_npm_outdated) || list=""
        n_after=$(lp_count "$list")
        echo "npm root-owned stage: outdated AFTER:  $n_after"
    else
        echo "npm root-owned stage: not available/readable - skipped."
    fi

    # ---- pip: only /usr/local packages that are not dnf-owned / shadowing ----
    if ! command -v python3 >/dev/null 2>&1 || ! python3 -m pip --version >/dev/null 2>&1; then
        echo "pip root-owned stage: python3 -m pip not available - skipped."
    elif lp_externally_managed; then
        echo "pip root-owned stage: externally managed Python (PEP 668) - skipped." >&2
    elif ! list=$(lp_pip_outdated); then
        echo "pip root-owned stage: could not read 'pip list --outdated' - skipped." >&2
    else
        n_before=$(lp_count "$list")
        echo "pip root-owned stage: outdated BEFORE: $n_before"
        while read -r p cur latest; do
            [[ -z "$p" ]] && continue
            if ! lp_valid_pip_name "$p"; then
                echo "  [SKIP] pip invalid package name: $p" >&2
                skipped=$((skipped + 1)); continue
            fi
            out=$(python3 -m pip show -f -- "$p" 2>/dev/null) || out=""
            loc=$(printf '%s\n' "$out" | lp_pip_location)
            case "$loc" in
                /usr/local/lib/*|/usr/local/lib64/*) ;;
                "") continue ;;
                "$HOME"/*|*/.local/lib/*|*/.local/lib64/*) continue ;;   # ~/.local: the user-level stage owns it
                *)
                    if lp_system_location "$loc"; then
                        echo "  [SKIP] pip $p: system-managed ($loc); update it through the host package manager (dnf) in the maintenance window"
                    else
                        echo "  [SKIP] pip $p: unmanaged location ($loc), not touched"
                    fi
                    skipped=$((skipped + 1)); continue ;;
            esac
            first=$(printf '%s\n' "$out" | awk '/^Files:/{f=1; next} f && NF && !found{sub(/^ +/,""); print; found=1}')
            if [[ -n "$first" ]] && rpm -qf "$loc/$first" >/dev/null 2>&1; then
                echo "  [SKIP] pip $p: dnf-owned ($loc)"
                skipped=$((skipped + 1)); continue
            fi
            if rpm -q --whatprovides "python3dist($(lp_norm_pip_name "$p"))" >/dev/null 2>&1; then
                echo "  [SKIP] pip $p: would shadow a dnf python3dist package"
                skipped=$((skipped + 1)); continue
            fi
            if out=$(sudo python3 -m pip install --upgrade -- "$p" 2>&1); then
                echo "  [OK]   pip (root) upgraded: $p $cur -> $latest"
                up=$((up + 1))
            else
                echo "  [FAIL] sudo pip install --upgrade -- $p" >&2
                printf '%s\n' "$out" | tail -3 | sed 's/^/         /' >&2
                failed=$((failed + 1))
            fi
        done <<< "$list"
        list=$(lp_pip_outdated) || list=""
        n_after=$(lp_count "$list")
        echo "pip root-owned stage: outdated AFTER:  $n_after"
    fi
    echo "root-owned: upgraded $up, skipped $skipped (dnf-owned/shadow/invalid/system), failed $failed"
    [[ $failed -gt 0 ]] && problems=$((problems + 1))
    return 0
}

language_packages() {
    local list n_before n_after p cur latest out changed failed uroot uloc
    echo
    echo "=== Language packages (host, user-level stage; opt-in) ==="

    # ---- npm (global) ----
    if ! command -v npm >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
        echo "npm: not installed on the host - skipped."
    elif ! list=$(lp_npm_outdated); then
        echo "npm: could not read 'npm outdated -g --json' - skipped." >&2
        problems=$((problems + 1))
    else
        n_before=$(lp_count "$list")
        echo "npm (global) outdated BEFORE: $n_before"
        changed=0; failed=0
        uroot=$(npm root -g 2>/dev/null || true)
        while read -r p; do
            [[ -z "$p" ]] && continue
            # Not writable by this user (root-owned prefix): the root-owned stage below
            # handles it; trying here would only produce a misleading EACCES failure.
            if [[ -n "$uroot" && -e "$uroot/$p" && ! -w "$uroot/$p" ]]; then
                echo "  [SKIP] npm $p: root-owned (handled by the root-owned stage below)"
                continue
            fi
            if out=$(npm update -g "$p" 2>&1); then
                echo "  [OK]   npm updated: $p"
                changed=$((changed + 1))
            else
                echo "  [FAIL] npm update -g $p" >&2
                printf '%s\n' "$out" | tail -3 | sed 's/^/         /' >&2
                failed=$((failed + 1))
            fi
        done <<< "$list"
        if [[ $failed -gt 0 ]]; then
            echo "  hint: EACCES means the global prefix is root-owned; point npm at a user prefix (npm config set prefix ~/.npm-global). The root-owned stage below handles those with a narrow sudo; this user-level stage never uses sudo." >&2
            problems=$((problems + 1))
        fi
        list=$(lp_npm_outdated) || list=""
        n_after=$(lp_count "$list")
        echo "npm (global) outdated AFTER:  $n_after  (updated $changed, failed $failed)"
    fi

    # ---- pip (host interpreter, --user) ----
    if ! command -v python3 >/dev/null 2>&1 || ! python3 -m pip --version >/dev/null 2>&1; then
        echo "pip: python3 -m pip not available on the host - skipped."
    elif ! list=$(lp_pip_outdated); then
        echo "pip: could not read 'pip list --outdated' - skipped." >&2
        problems=$((problems + 1))
    else
        n_before=$(lp_count "$list")
        echo "pip outdated BEFORE: $n_before"
        if lp_externally_managed; then
            echo "pip: this Python is externally managed (PEP 668) - skipped (no --break-system-packages, no sudo)." >&2
            echo "  to reduce the count: use a venv or 'pipx' for tools, or upgrade the distro package with dnf." >&2
        else
            changed=0; failed=0
            while read -r p cur latest; do
                [[ -z "$p" ]] && continue
                uloc=$(python3 -m pip show -- "$p" 2>/dev/null | lp_pip_location || true)
                if lp_system_location "$uloc"; then
                    echo "  [SKIP] pip $p: system-managed ($uloc); handled by dnf / the root-owned stage"
                    continue
                fi
                case "$uloc" in
                    ""|"$HOME"/*|*/.local/lib/*|*/.local/lib64/*) ;;
                    *) echo "  [SKIP] pip $p: unmanaged location ($uloc), not touched"; continue ;;
                esac
                if out=$(python3 -m pip install --user --upgrade "$p" 2>&1); then
                    echo "  [OK]   pip upgraded: $p $cur -> $latest"
                    changed=$((changed + 1))
                elif printf '%s' "$out" | grep -qi 'externally-managed-environment'; then
                    echo "  pip: externally managed environment - skipping the rest (no --break-system-packages, no sudo)." >&2
                    echo "  to reduce the count: use a venv or 'pipx', or upgrade the distro package with dnf." >&2
                    break
                else
                    echo "  [FAIL] pip install --user --upgrade $p" >&2
                    printf '%s\n' "$out" | tail -3 | sed 's/^/         /' >&2
                    failed=$((failed + 1))
                fi
            done <<< "$list"
            [[ $failed -gt 0 ]] && problems=$((problems + 1))
            list=$(lp_pip_outdated) || list=""
            n_after=$(lp_count "$list")
            echo "pip outdated AFTER:  $n_after  (upgraded $changed, failed $failed)"
        fi
    fi
    lp_root_stage
    echo "note: per-container npm/pip packages are NOT covered; only host packages: user-level ones, plus root-owned ones under /usr/local (npm prefix / pip) that are not dnf-owned. System-managed pip packages (e.g. /usr/lib64) are reported and left to dnf."
}

restore_host() {
    [[ $window_open -eq 1 ]] || return 0
    [[ $restored -eq 1 ]] && return 0
    echo "=== Restoring the host ==="
    # If running_boxes was cleared or empty, fall back to all known boxes
    if [[ ${#running_boxes[@]} -eq 0 ]]; then
        running_boxes=("${boxes[@]}")
    fi
    bring_boxes_up
    start_services
    restore_timers
    health_gate
    mesh_gate
    restored=1
}

on_exit() {
    local rc=$?
    # Ensure set -e does not abort early cleanup
    set +e
    if [[ -n "${CURRENT_UPGRADE_PID:-}" ]]; then
        pkill -P "$CURRENT_UPGRADE_PID" 2>/dev/null || true
        kill -TERM "$CURRENT_UPGRADE_PID" 2>/dev/null || true
    fi
    if [[ -n "${CURRENT_UPGRADE_BOX:-}" ]]; then
        podman stop -t 5 "$CURRENT_UPGRADE_BOX" 2>/dev/null || true
    fi
    if [[ $window_open -eq 1 && $restored -eq 0 ]]; then
        echo
        echo "!! stopping early — restoring everything before exiting" >&2
        restore_host || echo "!! RESTORE FAILED — intervene manually" >&2
        # Ensure non-zero exit code if interrupted during maintenance window
        if [[ $rc -eq 0 ]]; then
            rc=130
        fi
    fi
    exit "$rc"
}
trap on_exit INT TERM EXIT

# Read-only pending-update count for one running box. Prints a number or
# "unknown" and always exits 0. Uses cached metadata only: no refresh, no
# install. A failed exec (box unreachable, tool missing) is "unknown", never 0.
dry_box_count() {
    local name=$1 id=$2 raw
    case "$id" in
        fedora*)
            raw=$(timeout 60 podman exec "$name" dnf -q list --upgrades 2>/dev/null) \
                || { echo unknown; return 0; }
            printf '%s\n' "$raw" \
                | awk '$1=="Available"||$1=="Name"||$1=="Updating"||$1=="Last"{next} NF>=3{c++} END{print c+0}'
            ;;
        ubuntu*|debian*)
            raw=$(timeout 60 podman exec "$name" apt-get -s dist-upgrade 2>/dev/null) \
                || { echo unknown; return 0; }
            printf '%s\n' "$raw" | awk '/^[[:space:]]*Inst /{c++} END{print c+0}'
            ;;
        arch*)
            # NOTE: pacman -Qu exits 1 on empty (no upgrades), so count
            # in-box with awk (always exits 0); only a failed exec is unknown.
            raw=$(timeout 60 podman exec "$name" sh -c "pacman -Qu 2>/dev/null | awk 'NF{c++} END{print c+0}'" 2>/dev/null) \
                || { echo unknown; return 0; }
            raw=$(printf '%s' "$raw" | tr -d '[:space:]')
            [[ "$raw" =~ ^[0-9]+$ ]] && echo "$raw" || echo unknown
            ;;
        *)
            echo unknown
            ;;
    esac
}

# --------------------------------------------------------------------- plan --

discover

echo "=== fedora.local host-update v${VERSION} (mode: $MODE) ==="
echo "services to stop/restart (${#active_units[@]} active of ${#units[@]}):"
printf '  %s\n' "${active_units[@]:-none}"
echo "timers to pause (${#active_timers[@]}):"
printf '  %s\n' "${active_timers[@]:-none}"
echo "distrobox containers (${#boxes[@]}):"
printf '  %s\n' "${boxes[@]:-none}"
if [[ $SKIP_CONTAINER_UPDATES -eq 0 ]]; then
    echo "container packages: upgraded in place with distrobox-upgrade (in-release)"
else
    echo "container packages: SKIPPED (--skip-container-updates)"
fi
if [[ $LANGUAGE_PACKAGES -eq 1 ]]; then
    echo "language packages: host global npm + pip --user upgraded after the window (--language-packages)"
fi

if [[ "$MODE" == dry ]]; then
    echo
    echo "pending updates (cached metadata; nothing refreshed or installed):"
    host_count="unknown"
    if command -v dnf >/dev/null 2>&1; then
        if host_raw=$(timeout 120 dnf -q list --upgrades 2>/dev/null); then
            host_count=$(printf '%s\n' "$host_raw" \
                | awk '$1=="Available"||$1=="Name"||$1=="Updating"||$1=="Last"{next} NF>=3{c++} END{print c+0}')
        fi
    fi
    [[ "$host_count" =~ ^[0-9]+$ ]] || host_count="unknown"
    printf '  %-18s %-18s %-24s %s package(s)\n' "host" "fedora" "dnf upgrade -y" "$host_count"
    dry_total=0
    dry_unknown=0
    if [[ "$host_count" =~ ^[0-9]+$ ]]; then
        dry_total=$((dry_total + host_count))
    else
        dry_unknown=$((dry_unknown + 1))
    fi
    echo
    echo "in-container upgrade manager per box:"
    for name in "${running_boxes[@]}"; do
        id=$(timeout 20 podman exec "$name" sh -c '. /etc/os-release; echo "$ID $VERSION_ID"' 2>/dev/null || echo unknown)
        case "$id" in
            fedora*)         mgr="microdnf upgrade -y" ;;
            ubuntu*|debian*) mgr="apt-get dist-upgrade -y" ;;
            arch*)           mgr="pacman -S -u --noconfirm" ;;
            *)               mgr="(distrobox-upgrade default)" ;;
        esac
        count=$(dry_box_count "$name" "$id")
        [[ "$count" =~ ^[0-9]+$ ]] || count="unknown"
        printf '  %-18s %-18s %-24s %s package(s)\n' "$name" "$id" "$mgr" "$count"
        if [[ "$count" =~ ^[0-9]+$ ]]; then
            dry_total=$((dry_total + count))
        else
            dry_unknown=$((dry_unknown + 1))
        fi
    done
    stopped=$(( ${#boxes[@]} - ${#running_boxes[@]} ))
    if [[ $stopped -gt 0 ]]; then
        echo "  ($stopped known box(es) stopped — not counted; upgrades run in running boxes only)"
    fi
    echo
    if [[ $dry_unknown -eq 0 ]]; then
        echo "TOTAL: $dry_total package(s) pending across host + ${#running_boxes[@]} running box(es)."
    else
        echo "TOTAL: $dry_total package(s) pending (plus $dry_unknown source(s) reporting unknown)."
    fi
    echo
    echo "=== dry run: nothing changed. Run without --dry-run to apply. ==="
    exit 0
fi

if [[ "$MODE" == verify ]]; then
    echo
    echo "=== Verifying every distrobox container (nothing stopped) ==="
    verify_boxes
    health_gate
    mesh_gate
    echo
    if [[ $problems -eq 0 ]]; then
        echo "=== Done (v${VERSION}): all containers enterable, ZenithGrid healthy. ==="
    else
        echo "=== Done WITH $problems PROBLEM(S): see messages above. ==="
        exit 1
    fi
    exit 0
fi

if [[ "$MODE" == restore ]]; then
    echo
    echo "=== Restoring / repairing all enabled services & timers ==="
    if [[ ${#running_boxes[@]} -eq 0 ]]; then
        running_boxes=("${boxes[@]}")
    fi
    bring_boxes_up
    start_services
    restore_timers
    health_gate
    mesh_gate
    echo
    if [[ $problems -eq 0 ]]; then
        echo "=== Done (v${VERSION}): all services active and ZenithGrid healthy. ==="
    else
        echo "=== Done WITH $problems PROBLEM(S): see messages above. ==="
        exit 1
    fi
    exit 0
fi

# ------------------------------------------------------------ maintenance ----

# Pre-flight check: validate sudo access BEFORE opening the maintenance window.
# If sudo needs a password or fails, abort before stopping any container or service.
if ! sudo -v 2>/dev/null; then
    echo "Authenticating sudo credentials for dnf upgrade..."
    if ! sudo -v; then
        echo "ERROR: sudo authentication failed. Maintenance window aborted (nothing stopped)." >&2
        exit 1
    fi
fi

echo
echo "=== Closing the maintenance window ==="
window_open=1

echo "1. Pausing ${#active_timers[@]} timer(s)..."
for t in "${active_timers[@]}"; do
    systemctl --user stop "$t" 2>/dev/null || true
done

echo "2. Stopping ${#active_units[@]} service(s)..."
stop_services

echo "3. Stopping ${#running_boxes[@]} container(s)..."
idx=0
for name in "${running_boxes[@]}"; do
    idx=$((idx + 1))
    printf '  [%2d/%2d] Stopping %-18s ' "$idx" "${#running_boxes[@]}" "$name"
    wait_exec_drain "$name"
    if stop_box "$name"; then
        echo "stopped"
    else
        echo "WARNING: still running (continuing)" >&2
    fi
done

echo "4. Running dnf update..."
sudo dnf upgrade --refresh -y

echo "5. Starting containers back..."
bring_boxes_up

if [[ $SKIP_CONTAINER_UPDATES -eq 0 ]]; then
    echo "6. Upgrading packages inside every container..."
    upgrade_containers
else
    echo "6. Skipped container upgrades (--skip-container-updates)"
fi

echo "7. Restoring services, timers and health..."
restore_host

if [[ $LANGUAGE_PACKAGES -eq 1 ]]; then
    echo "8. Upgrading host language packages (npm -g, pip --user)..."
    language_packages
fi

echo
if [[ $problems -eq 0 ]]; then
    echo "=== Update complete (v${VERSION}): all containers enterable, all services active. ==="
else
    echo "=== Update complete WITH $problems PROBLEM(S) (v${VERSION}): see messages above. ==="
    exit 1
fi
