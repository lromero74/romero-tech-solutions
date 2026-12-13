#!/usr/bin/env bash
# Tests for deploy-fedora.sh using stub ssh/curl/git on PATH. Never touches a real host.
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/deploy-fedora.sh"
ROOT=$(mktemp -d)
trap 'rm -rf "$ROOT"' EXIT
STUB="$ROOT/bin"
mkdir -p "$STUB"

RTSDIR=/home/louis/romero-tech-solutions

cat > "$STUB/ssh" <<'EOF'
#!/usr/bin/env bash
S=${STUB_STATE:?}
cmd=${*: -1}
printf '%s\n' "$cmd" >> "$S/ssh.log"
RTS=/home/louis/romero-tech-solutions
TAGSHA=${TAG_SHA:-2222222}
case "$cmd" in
  *"date -d"*) echo 2000 ;;
  *"date +%s"*) echo 1000 ;;
  *"status --short"*) : ;;
  *"fetch --tags"*) : ;;
  *"rev-parse HEAD"*) if [[ -f $S/head ]]; then cat "$S/head"; else echo "${PROD_HEAD:-1111111}"; fi ;;
  *"rev-parse origin/main"*) echo "$TAGSHA" ;;
  *"refs/tags/"*) echo "$TAGSHA" ;;
  *"merge-base --is-ancestor"*) : ;;
  *"diff --name-only"*) printf '%s\n' ${CHANGED:-backend/routes/x.js src/App.tsx public/version.json package.json} ;;
  *"integrity"*) echo "${DEPS:-0}" ;;
  *"is-active rts-watchdog.timer"*) echo "${WD_ACTIVE:-active}" ;;
  *"is-active rts rts-frontend"*) printf 'active\nactive\n' ;;
  *"stop rts-watchdog"*|*"start rts-watchdog"*) : ;;
  *"stop rts-frontend"*|*"start rts-frontend"*) : ;;
  *"stop rts"*) [[ ${STALE:-0} == 1 ]] || rm -f "$S/holder" ;;
  *"start rts"*) echo 5000 > "$S/holder"; touch "$S/started" ;;
  *"pull --ff-only"*) echo "$TAGSHA" > "$S/head" ;;
  *"vite build"*) [[ ${FAIL_AT:-} == build ]] && exit 1; : ;;
  *"npm install"*) : ;;
  *"dist.new/version.json"*) echo "{\"version\": \"${NEW_VERSION:-1.113.5}\"}" ;;
  *"dist/version.json"*) echo "{\"version\": \"${PUBLIC_VERSION:-1.113.5}\"}" ;;
  *"ss -H -ltnp"*)
    if [[ $cmd == *":3001"* ]]; then
      [[ -f $S/holder ]] && printf 'LISTEN 0 511 127.0.0.1:3001 0.0.0.0:* users:(("node",pid=%s,fd=18))\n' "$(cat "$S/holder")"
    else
      printf 'LISTEN 0 511 *:3005 *:* users:(("node",pid=6000,fd=18))\n'
    fi
    exit 0 ;;
  *"readlink /proc/4242/cwd"*) echo "${HOLDER_CWD:-$RTS/backend}" ;;
  *"readlink /proc/5000/cwd"*) echo "$RTS/backend" ;;
  *"readlink /proc/"*) echo "$RTS" ;;
  *"ps -o ppid="*) echo 1 ;;
  *"kill -TERM"*) [[ ${TERM_WORKS:-1} == 1 ]] && rm -f "$S/holder"; : ;;
  *"kill -KILL"*) rm -f "$S/holder" ;;
  *"/api/health"*) echo ok ;;
  *"127.0.0.1:3003"*)
    if [[ -f $S/started && -n ${OTHER_AFTER_3003:-} ]]; then echo "$OTHER_AFTER_3003"; else echo 200; fi ;;
  *"curl"*) echo 200 ;;
  *) : ;;
esac
exit 0
EOF

cat > "$STUB/curl" <<'EOF'
#!/usr/bin/env bash
S=${STUB_STATE:?}
printf '%s\n' "$*" >> "$S/curl.log"
url=${*: -1}
for a in "$@"; do [[ $a == %\{http_code\} ]] && { echo 200; exit 0; }; done
case "$url" in
  *version.json) echo "{\"version\": \"${PUBLIC_VERSION:-1.113.5}\"}" ;;
  *) echo ok ;;
esac
EOF

cat > "$STUB/git" <<'EOF'
#!/usr/bin/env bash
S=${STUB_STATE:?}
printf '%s\n' "$*" >> "$S/git.log"
case "$*" in
  *"rev-parse origin/main"*) echo "${MAIN_SHA:-2222222}" ;;
  *"rev-parse"*refs/tags/*) echo "${TAG_SHA:-2222222}" ;;
  *) : ;;
esac
exit 0
EOF
chmod +x "$STUB"/*

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  ok   - $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL - $1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

S=""; RC=0; OUT=""
run_deploy() {
  S=$(mktemp -d "$ROOT/state.XXXXXX")
  echo 4242 > "$S/holder"
  OUT="$S/out"
  STUB_STATE="$S" PATH="$STUB:$PATH" DEPLOY_WAIT_SCALE=0 bash "$SCRIPT" "$@" > "$OUT" 2>&1
  RC=$?
}
LOG() { echo "$S/ssh.log"; }
cnt() { grep -cE "$1" "$S/ssh.log" 2>/dev/null || true; }
firstline() { grep -nE -m1 "$1" "$S/ssh.log" 2>/dev/null | cut -d: -f1; }
MUT='systemctl --user (stop|start|restart) rts|kill|pull|npm (run|install)|vite build|dist\.prev'

echo "(a) dry-run"
run_deploy v1.113.5 --dry-run
check "dry-run exits 0" '[[ $RC -eq 0 ]]'
check "dry-run did issue read-only remote preflight" '[[ -s $S/ssh.log ]]'
check "dry-run issued zero mutating remote commands" '[[ $(cnt "$MUT") -eq 0 ]]'
check "dry-run prints PLAN" 'grep -q PLAN "$OUT"'

echo "(b) watchdog ordering and resume on failure"
run_deploy v1.113.5
check "happy path exits 0" '[[ $RC -eq 0 ]]'
w=$(firstline 'stop rts-watchdog.timer'); u=$(firstline 'systemctl --user stop rts( |$)')
check "watchdog stopped before first unit stop" '[[ -n $w && -n $u && $w -lt $u ]]'
check "watchdog restarted at end (happy)" '[[ $(cnt "start rts-watchdog.timer") -eq 1 ]]'
check "happy path killed nothing" '[[ $(cnt "kill") -eq 0 ]]'
FAIL_AT=build run_deploy v1.113.5
check "forced build failure exits non-zero" '[[ $RC -ne 0 ]]'
check "watchdog restarted after forced failure" '[[ $(cnt "start rts-watchdog.timer") -eq 1 ]]'
b=$(firstline 'vite build'); w2=$(firstline 'start rts-watchdog.timer')
check "watchdog start comes after failing step" '[[ -n $b && -n $w2 && $w2 -gt $b ]]'
check "failure names the step" 'grep -q "FAILED during step" "$OUT"'
WD_ACTIVE=inactive run_deploy v1.113.5
check "pre-paused watchdog: deploy still succeeds" '[[ $RC -eq 0 ]]'
check "pre-paused watchdog: left alone (never started)" '[[ $(cnt "start rts-watchdog.timer") -eq 0 && $(cnt "stop rts-watchdog.timer") -eq 0 ]]'
check "pre-paused watchdog: loud warning with the fix command" 'grep -q "WARNING: rts-watchdog.timer was .inactive. before this deploy" "$OUT" && grep -q "systemctl --user start rts-watchdog.timer" "$OUT"'
run_deploy v1.113.5
check "active watchdog: no warning" '! grep -q "WARNING: rts-watchdog.timer was" "$OUT"'

echo "(c) port-holder proof-before-kill"
STALE=1 HOLDER_CWD=/home/louis/other-app run_deploy v1.113.5
check "foreign holder: deploy fails" '[[ $RC -ne 0 ]]'
check "foreign holder: never killed" '[[ $(cnt "kill") -eq 0 ]]'
check "foreign holder: watchdog still resumed" '[[ $(cnt "start rts-watchdog.timer") -eq 1 ]]'
STALE=1 run_deploy v1.113.5
check "rts holder: succeeds" '[[ $RC -eq 0 ]]'
t=$(firstline 'kill -TERM')
before=$(head -n "${t:-1}" "$S/ssh.log" | grep -cE 'ss -H -ltnp.*:3001')
check "rts holder: TERM sent only after >=30 port polls" '[[ -n $t && $before -ge 30 ]]'
check "rts holder: no KILL when TERM works" '[[ $(cnt "kill -KILL") -eq 0 ]]'
check "rts holder: cwd proof requested before TERM" '[[ $(firstline "readlink /proc/4242/cwd") -lt $t ]]'
STALE=1 TERM_WORKS=0 run_deploy v1.113.5
t=$(firstline 'kill -TERM'); k=$(firstline 'kill -KILL')
check "stubborn holder: TERM before KILL" '[[ -n $t && -n $k && $t -lt $k ]]'

echo "(d) forbidden constructs in script text"
check "no forbidden commands" '! grep -nE "pkill|killall|kill -9 \$\(|git reset|git clean|rm -rf|\beval\b" "$SCRIPT"'

echo "(e) tag validation before any ssh"
for t in v1.2 1.2.3 'v1.2.3;id' 'v1.2.3-beta' ''; do
  run_deploy "$t"
  check "tag '$t' rejected, no ssh" '[[ $RC -ne 0 && ! -e $S/ssh.log ]]'
done

echo "(f) regression in other service"
OTHER_AFTER_3003=500 run_deploy v1.113.5
check "other-service regression exits non-zero" '[[ $RC -ne 0 ]]'
check "regression warning printed" 'grep -q "REGRESSION" "$OUT"'
check "watchdog resumed" '[[ $(cnt "start rts-watchdog.timer") -eq 1 ]]'

echo "(g) idempotent re-run (prod already at tag)"
PROD_HEAD=2222222 run_deploy v1.113.5
check "exits 0" '[[ $RC -eq 0 ]]'
check "no pull/build/unit stop/kill" '[[ $(cnt "pull|npm (run|install)|vite build|mv dist|systemctl --user stop rts( |$)|kill") -eq 0 ]]'

echo "(i) atomic frontend build + swap"
run_deploy v1.113.5
check "happy path exits 0" '[[ $RC -eq 0 ]]'
bl=$(firstline 'vite build --outDir dist.new'); sw=$(firstline 'mv dist dist.prev && mv dist.new dist')
check "build into dist.new issued" '[[ -n $bl ]]'
check "build precedes swap" '[[ -n $bl && -n $sw && $bl -lt $sw ]]'
check "swap is exactly one remote command" '[[ $(cnt "mv dist dist.prev && mv dist.new dist") -eq 1 && $(cnt "mv dist") -eq 1 ]]'
check "leftover dist.new removed with plain rm -r on literal path" '[[ $(cnt "rm -r -- $RTSDIR/dist.new") -ge 1 && $(cnt "rm -rf") -eq 0 ]]'
check "old dist.prev removed in the swap command" 'grep -E "rm -r -- $RTSDIR/dist.prev.*mv dist dist.prev" "$S/ssh.log" >/dev/null'
check "build never targets real dist directly" '[[ $(cnt "npm run build") -eq 0 ]]'
check "no frontend restart added" '[[ $(cnt "(stop|start) rts-frontend") -eq 0 ]]'
check "rollback hint printed" 'grep -q "mv dist dist.bad && mv dist.prev dist" "$OUT"'
v=$(firstline 'dist.new/version.json'); check "dist.new validated before swap" '[[ -n $v && $v -lt $sw ]]'
FAIL_AT=build run_deploy v1.113.5
check "build failure: exits non-zero" '[[ $RC -ne 0 ]]'
check "build failure: no swap issued" '[[ $(cnt "mv dist") -eq 0 ]]'
check "build failure: watchdog resumed" '[[ $(cnt "start rts-watchdog.timer") -eq 1 ]]'
NEW_VERSION=0.0.1 run_deploy v1.113.5
check "validation failure: exits non-zero" '[[ $RC -ne 0 ]]'
check "validation failure: no swap issued" '[[ $(cnt "mv dist") -eq 0 ]]'
check "validation failure: dist.new left (no rm after build)" '[[ $(cnt "rm -r") -eq 1 ]]'
check "validation failure: watchdog resumed" '[[ $(cnt "start rts-watchdog.timer") -eq 1 ]]'

echo "(h) tag must equal origin/main"
MAIN_SHA=3333333 run_deploy v1.113.5
check "tag != origin/main rejected before ssh" '[[ $RC -ne 0 && ! -e $S/ssh.log ]]'

echo
echo "passed=$PASS failed=$FAIL"
[[ $FAIL -eq 0 ]]
