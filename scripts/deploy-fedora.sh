#!/usr/bin/env bash
# Safe, idempotent deploy of an already-tagged RTS release to fedora.local.
#
# Usage: scripts/deploy-fedora.sh <vX.Y.Z> [--dry-run] [--restart-frontend] [--host fedora.local]
#
# Rule: the tag must point at the same commit as origin/main (the tag is the
# release; prod only ever fast-forwards to origin/main).
#
# Lessons encoded (2026-12-05):
#  - `systemctl --user stop` does not reap node/serve processes inside the
#    distrobox, so we wait for the port, and only kill a holder after proving
#    via /proc/<pid>/cwd (read inside the box) that it belongs to RTS.
#  - rts-watchdog.timer races manual restarts: paused first, resumed by a trap.
#    A timer that was already stopped is left alone, with a loud warning at exit.
#  - frontend serve is restarted only on --restart-frontend; normally a rebuild
#    of dist/ is enough.
# Never auto-rolls back. Reads no secrets.
set -euo pipefail

HOST=fedora.local
TAG=""
DRY=0
RESTART_FE=0
PROD_DIR=/home/louis/romero-tech-solutions
BOX=rts-box
BOXRUN="distrobox enter $BOX --"
SCALE=${DEPLOY_WAIT_SCALE:-1}
STEP="argument parsing"
REMOTE_PHASE=0
WD_PAUSED=0
WD_LEFT_STATE=""

fail() { echo "ERROR: $*" >&2; exit 1; }

usage() {
  echo "usage: $0 <vX.Y.Z> [--dry-run] [--restart-frontend] [--host <host>]" >&2
  exit 2
}

step() { STEP="$1"; echo; echo "=== $1 ==="; }

nap() { sleep $(( $1 * SCALE )); }

# The ONLY path to the remote host. One string, run by the remote shell; every
# interpolated value is validated (tag regex, numeric pids, fixed paths).
rexec() {
  printf '[remote] %s\n' "$1" >&2
  ssh -o BatchMode=yes -o ConnectTimeout=10 -- "$HOST" "$1"
}

print_state() {
  echo "--- current state on $HOST (best effort) ---" >&2
  rexec "git -C $PROD_DIR rev-parse HEAD; systemctl --user is-active rts rts-frontend rts-watchdog.timer" >&2 || true
  echo "No automatic rollback was attempted. To go back, inspect with 'git -C $PROD_DIR log --oneline -5'," >&2
  echo "then check out the previous tag deliberately and rebuild; do not reset or clean prod blindly." >&2
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if [[ $rc -ne 0 ]]; then
    echo >&2
    echo "FAILED during step: $STEP (exit $rc)" >&2
    [[ $REMOTE_PHASE -eq 1 ]] && print_state
  fi
  if [[ $WD_PAUSED -eq 1 ]]; then
    echo "Resuming rts-watchdog.timer" >&2
    rexec "systemctl --user start rts-watchdog.timer" || echo "WARNING: could not restart rts-watchdog.timer; start it manually" >&2
  fi
  if [[ -n $WD_LEFT_STATE ]]; then
    # Deliberately not started (an operator may have stopped it on purpose), but never silently.
    echo "WARNING: rts-watchdog.timer was '$WD_LEFT_STATE' before this deploy and was left that way." >&2
    echo "         If that is not intentional, start it: ssh $HOST systemctl --user start rts-watchdog.timer" >&2
  fi
  exit $rc
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# ---- argument parsing and validation (no ssh before this completes) ----
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --restart-frontend) RESTART_FE=1 ;;
    --host) [[ $# -ge 2 ]] || usage; HOST=$2; shift ;;
    -*) usage ;;
    *) [[ -z $TAG ]] || usage; TAG=$1 ;;
  esac
  shift
done
[[ -n $TAG ]] || usage
[[ $TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "tag '$TAG' must match vX.Y.Z"
[[ $HOST =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "invalid host '$HOST'"
[[ $SCALE =~ ^[0-9]+$ ]] || fail "DEPLOY_WAIT_SCALE must be an integer"
TAG_VERSION=${TAG#v}

cd "$(dirname "$0")/.."

# ---- helpers ----
port_pids() { # port -> unique pids listening, one per line
  local out
  out=$(rexec "$BOXRUN ss -H -ltnp 'sport = :$1'") || out=""
  printf '%s\n' "$out" | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true
}

wait_port_free() { # port polls
  local i
  for ((i = 0; i < $2; i++)); do
    [[ -z $(port_pids "$1") ]] && return 0
    nap 1
  done
  return 1
}

# Kill listeners on a port only after each one proves to be RTS's via cwd.
# $3=1 also targets a parent npx/serve wrapper (same cwd proof required).
kill_holders() { # port want_cwd with_parent
  local port=$1 want=$2 withp=$3 pid cwd ppid pcwd pcmd targets="" t
  for pid in $(port_pids "$port"); do
    [[ $pid =~ ^[0-9]+$ ]] || fail "non-numeric pid '$pid'"
    cwd=$(rexec "$BOXRUN readlink /proc/$pid/cwd" || true)
    if [[ $cwd != "$want" ]]; then
      echo "REFUSING to kill pid $pid on :$port: cwd '$cwd' is not '$want' (not provably RTS)" >&2
      return 1
    fi
    if [[ $withp -eq 1 ]]; then
      ppid=$(rexec "$BOXRUN ps -o ppid= -p $pid" | tr -d ' ' || true)
      if [[ $ppid =~ ^[0-9]+$ && $ppid -gt 1 ]]; then
        pcwd=$(rexec "$BOXRUN readlink /proc/$ppid/cwd" || true)
        pcmd=$(rexec "$BOXRUN cat /proc/$ppid/cmdline | tr '\\0' ' '" || true)
        case "$pcmd" in
          *npx*|*"npm exec"*|*serve*) [[ $pcwd == "$want" ]] && targets="$targets $ppid" ;;
        esac
      fi
    fi
    targets="$targets $pid"
  done
  [[ -n $targets ]] || return 0
  for t in $targets; do rexec "$BOXRUN kill -TERM $t" || true; done
  if ! wait_port_free "$port" 5; then
    for t in $targets; do rexec "$BOXRUN kill -KILL $t" || true; done
  fi
}

ensure_port_free() { # port want_cwd with_parent
  if wait_port_free "$1" 30; then return 0; fi
  echo "Port $1 still held after 30s wait; attempting proof-based kill" >&2
  kill_holders "$1" "$2" "$3" || fail "port $1 held by a process not proven to be RTS; left alone"
  wait_port_free "$1" 10 || fail "port $1 still held after kill"
}

code_of() { # url -> http code (000 on failure), local
  curl -s -o /dev/null -w '%{http_code}' -m 15 "$1" || true
}

rcode_of() { # port -> http code from the host's loopback
  rexec "curl -s -o /dev/null -w '%{http_code}' -m 10 http://127.0.0.1:$1/ || true"
}

probe_others() {
  echo "tradebot $(code_of https://tradebot.romerotechsolutions.com/api/health)"
  local p
  for p in 3002 3003 3004; do echo "port$p $(rcode_of "$p")"; done
}

check_dist_version() { # dir name under PROD_DIR (dist or dist.new)
  local d=$1 dv
  dv=$(rexec "cat $PROD_DIR/$d/version.json" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
  [[ $dv == "$TAG_VERSION" ]] || fail "$d/version.json says '$dv', expected '$TAG_VERSION'"
  echo "$d/version.json = $dv"
}

# ---- step 1: local preflight ----
step "local preflight"
git fetch --tags origin
git ls-remote --exit-code --tags origin "refs/tags/$TAG" >/dev/null || fail "tag $TAG does not exist on origin"
TAG_SHA=$(git rev-parse "refs/tags/$TAG^{commit}")
MAIN_SHA=$(git rev-parse origin/main)
[[ $TAG_SHA =~ ^[0-9a-f]{7,40}$ && $MAIN_SHA =~ ^[0-9a-f]{7,40}$ ]] || fail "unexpected sha output"
git merge-base --is-ancestor "$TAG_SHA" "$MAIN_SHA" || fail "$TAG is not an ancestor of origin/main"
[[ $TAG_SHA == "$MAIN_SHA" ]] || fail "$TAG ($TAG_SHA) is not origin/main ($MAIN_SHA); deploy requires tag == origin/main"
echo "target $TAG = $TAG_SHA (== origin/main)"

# ---- step 2: remote preflight (read-only) ----
step "remote preflight (read-only)"
REMOTE_PHASE=1
rexec "git -C $PROD_DIR fetch --tags origin"
DIRTY=$(rexec "git -C $PROD_DIR status --short | grep -v '^??' || true")
[[ -z $DIRTY ]] || fail "prod checkout has tracked local changes; refusing: $DIRTY"
PROD_HEAD=$(rexec "git -C $PROD_DIR rev-parse HEAD")
R_TAG=$(rexec "git -C $PROD_DIR rev-parse 'refs/tags/$TAG^{commit}'")
R_MAIN=$(rexec "git -C $PROD_DIR rev-parse origin/main")
[[ $PROD_HEAD =~ ^[0-9a-f]{7,40}$ ]] || fail "unexpected prod HEAD '$PROD_HEAD'"
[[ $R_TAG == "$TAG_SHA" ]] || fail "prod sees $TAG as '$R_TAG', local says $TAG_SHA"
[[ $R_MAIN == "$TAG_SHA" ]] || fail "prod origin/main is '$R_MAIN', not the tag; pull would not land on $TAG"
rexec "git -C $PROD_DIR merge-base --is-ancestor $PROD_HEAD $TAG_SHA" || fail "prod HEAD $PROD_HEAD is not an ancestor of $TAG (ff-only impossible)"
CHANGED=$(rexec "git -C $PROD_DIR diff --name-only $PROD_HEAD $TAG_SHA")
DEPS_N=$(rexec "git -C $PROD_DIR diff -U0 $PROD_HEAD $TAG_SHA -- package.json package-lock.json | grep -E '^[+-] ' | grep -v '\"version\"' | grep -cE 'integrity|\"[@a-z0-9/._-]+\": \"[~^0-9<>=*]' || true")

BACKEND=0; FRONT=0; DEPS=0
while IFS= read -r f; do
  case "$f" in
    backend/*) BACKEND=1 ;;
    src/*|public/*|index.html|vite.config.*|tsconfig*.json|package.json|package-lock.json|tailwind.config.*|postcss.config.*) FRONT=1 ;;
  esac
done <<EOT
$CHANGED
EOT
[[ $DEPS_N =~ ^[0-9]+$ && $DEPS_N -gt 0 ]] && DEPS=1
ALREADY=0
[[ $PROD_HEAD == "$TAG_SHA" ]] && ALREADY=1

# ---- step 3: plan ----
step "plan"
echo "PLAN for $TAG on $HOST"
echo "  prod HEAD : $PROD_HEAD"
echo "  target    : $TAG_SHA"
if [[ $ALREADY -eq 1 ]]; then
  echo "  prod already at target: no pull/build/restart; verification only"
else
  echo "  pull      : git pull --ff-only origin main"
  echo "  npm install in rts-box : $([[ $DEPS -eq 1 ]] && echo yes || echo no)"
  echo "  frontend rebuild (atomic: vite build into dist.new, validate, swap to dist, keep dist.prev) : $([[ $FRONT -eq 1 ]] && echo yes || echo no)"
  echo "  restart rts (backend) : $([[ $BACKEND -eq 1 ]] && echo yes || echo no)"
fi
echo "  restart rts-frontend (serve) : $([[ $RESTART_FE -eq 1 ]] && echo 'yes (--restart-frontend)' || echo no)"
echo "  watchdog  : paused during deploy, resumed on exit if it was active"
if [[ $DRY -eq 1 ]]; then
  echo "Dry run: no mutating commands issued."
  exit 0
fi

# ---- step 4: deploy ----
step "pre-deploy snapshot of other services"
SNAP_BEFORE=$(probe_others)
echo "$SNAP_BEFORE"

step "pause watchdog"
WD_STATE=$(rexec "systemctl --user is-active rts-watchdog.timer || true")
if [[ $WD_STATE == active ]]; then
  WD_PAUSED=1
  rexec "systemctl --user stop rts-watchdog.timer"
else
  echo "watchdog timer was '$WD_STATE'; leaving it alone"
  WD_LEFT_STATE=$WD_STATE
fi

BE_EPOCH=""; FE_EPOCH=""
if [[ $ALREADY -eq 0 ]]; then
  step "git pull --ff-only"
  rexec "git -C $PROD_DIR pull --ff-only origin main"
  NEW_HEAD=$(rexec "git -C $PROD_DIR rev-parse HEAD")
  [[ $NEW_HEAD == "$TAG_SHA" ]] || fail "prod HEAD is $NEW_HEAD after pull, expected $TAG_SHA"

  if [[ $DEPS -eq 1 ]]; then
    step "npm install (dependencies changed)"
    rexec "$BOXRUN bash -lc 'cd $PROD_DIR && npm install'"
  fi
  if [[ $FRONT -eq 1 ]]; then
    step "frontend build (into dist.new; dist/ untouched until validated)"
    rexec "$BOXRUN bash -lc '[ ! -e $PROD_DIR/dist.new ] || rm -r -- $PROD_DIR/dist.new; cd $PROD_DIR && npx vite build --outDir dist.new --emptyOutDir'" \
      || fail "frontend build failed; dist/ untouched, partial output (if any) left in $PROD_DIR/dist.new for inspection"
    rexec "test -f $PROD_DIR/dist.new/index.html" || fail "dist.new/index.html missing; dist/ untouched, dist.new left for inspection"
    check_dist_version dist.new
    step "swap dist.new -> dist (atomic renames)"
    rexec "$BOXRUN bash -lc 'cd $PROD_DIR && { [ ! -e $PROD_DIR/dist.prev ] || rm -r -- $PROD_DIR/dist.prev; } && mv dist dist.prev && mv dist.new dist'"
    echo "Swapped. Previous build kept at $PROD_DIR/dist.prev. Manual rollback (not automated):"
    echo "  cd $PROD_DIR && mv dist dist.bad && mv dist.prev dist"
  fi
  if [[ $BACKEND -eq 1 ]]; then
    step "restart rts (backend)"
    rexec "systemctl --user stop rts"
    ensure_port_free 3001 "$PROD_DIR/backend" 0
    BE_EPOCH=$(rexec "date +%s")
    rexec "systemctl --user start rts"
    step "wait for backend health"
    up=0
    for ((i = 0; i < 30; i++)); do
      if rexec "curl -fsS http://127.0.0.1:3001/api/health" >/dev/null 2>&1; then up=1; break; fi
      nap 1
    done
    [[ $up -eq 1 ]] || fail "backend did not answer /api/health within 30s"
  fi
fi
if [[ $RESTART_FE -eq 1 ]]; then
  step "restart rts-frontend (serve)"
  rexec "systemctl --user stop rts-frontend"
  ensure_port_free 3005 "$PROD_DIR" 1
  FE_EPOCH=$(rexec "date +%s")
  rexec "systemctl --user start rts-frontend"
  up=0
  for ((i = 0; i < 30; i++)); do
    if rexec "curl -fsS -o /dev/null http://127.0.0.1:3005/" >/dev/null 2>&1; then up=1; break; fi
    nap 1
  done
  [[ $up -eq 1 ]] || fail "frontend did not answer on :3005 within 30s"
fi

# ---- step 5: verify ----
step "verify listeners"
verify_port() { # port restart_epoch_or_empty
  local pids n pid started
  pids=$(port_pids "$1")
  n=$(printf '%s\n' "$pids" | grep -c . || true)
  [[ $n -eq 1 ]] || fail "expected exactly one process listening on :$1, found $n ($(echo $pids))"
  pid=$pids
  [[ $pid =~ ^[0-9]+$ ]] || fail "bad pid '$pid'"
  if [[ -n $2 ]]; then
    started=$(rexec "date -d \"\$($BOXRUN ps -o lstart= -p $pid)\" +%s")
    [[ $started =~ ^[0-9]+$ && $started -ge $(( $2 - 1 )) ]] || fail "pid $pid on :$1 started at '$started', before the restart at $2 (stale process?)"
  fi
  echo ":$1 -> pid $pid ok"
}
verify_port 3001 "$BE_EPOCH"
verify_port 3005 "$FE_EPOCH"

step "verify units"
rexec "systemctl --user is-active rts rts-frontend" || fail "a unit is not active"

step "verify dist and public endpoints"
check_dist_version dist
PUB=$(curl -fsS -m 15 https://romerotechsolutions.com/version.json | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1) || PUB=""
[[ $PUB == "$TAG_VERSION" ]] || fail "public version.json says '$PUB', expected '$TAG_VERSION'"
echo "public version = $PUB"
API=$(code_of https://api.romerotechsolutions.com/api/health)
[[ $API == 200 ]] || fail "api health returned $API"
echo "api health = $API"

step "other services regression check"
SNAP_AFTER=$(probe_others)
echo "$SNAP_AFTER"
REGRESSED=""
while read -r name before; do
  [[ -n $name ]] || continue
  after=$(printf '%s\n' "$SNAP_AFTER" | awk -v n="$name" '$1 == n { print $2 }')
  case "$before" in 2*|3*) case "$after" in 2*|3*) ;; *) REGRESSED="$REGRESSED $name($before->$after)" ;; esac ;; esac
done <<EOT
$SNAP_BEFORE
EOT
if [[ -n $REGRESSED ]]; then
  echo "!!!!!! REGRESSION in other services:$REGRESSED !!!!!!" >&2
  exit 3
fi

echo
echo "DEPLOY OK: $TAG ($TAG_SHA) is live on $HOST"
