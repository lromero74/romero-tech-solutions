#!/usr/bin/env bash
# Tests fedora-host-update.sh flag parsing and --help only (no dnf/podman/network).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/fedora-host-update.sh"
PASS=0; FAIL=0
check() { if eval "$2"; then PASS=$((PASS+1)); echo "  ok   $1"; else FAIL=$((FAIL+1)); echo "  FAIL $1"; fi; }

help=$("$SCRIPT" --help 2>&1); rc=$?
check "--help exits 0" '[[ $rc -eq 0 ]]'
check "--help documents --language-packages" 'grep -q -- "--language-packages" <<<"$help"'
check "--help states no --break-system-packages" 'grep -q -- "--break-system-packages" <<<"$help"'
check "--help still documents --skip-container-updates" 'grep -q -- "--skip-container-updates" <<<"$help"'

out=$("$SCRIPT" --language-packages --version 2>&1); rc=$?
check "--language-packages is accepted (with --version exits 0)" '[[ $rc -eq 0 && $out == fedora-host-update* ]]'
out=$("$SCRIPT" --skip-container-updates --language-packages --version 2>&1); rc=$?
check "flags combine in any order" '[[ $rc -eq 0 ]]'
out=$("$SCRIPT" --language-packages --bogus 2>&1); rc=$?
check "unknown flag after a valid one is rejected (exit 2)" '[[ $rc -eq 2 && $out == *"unknown argument: --bogus"* ]]'
out=$("$SCRIPT" --bogus 2>&1); rc=$?
check "unknown flag rejected (exit 2)" '[[ $rc -eq 2 ]]'
check "language step is gated behind the flag" 'grep -q "LANGUAGE_PACKAGES -eq 1" "$SCRIPT"'

# ---- root-owned language-package stage (lp_root_stage), run against PATH shims ----
# The real script is never executed: its lp_* functions are extracted and
# sourced in a subshell where sudo/npm/node/python3/rpm are logging stubs.
REAL_PY=$(command -v python3)
T=$(mktemp -d); trap 'chmod -R u+w "${T:?}" 2>/dev/null; rm -rf "${T:?}"' EXIT
mkdir -p "$T/bin" "$T/show" "$T/root"
EXTRACT="$T/lp.sh"
awk '/^# ---- root-owned stage helpers ----/{f=1} /^language_packages\(\)/{f=0} f' "$SCRIPT" > "$EXTRACT"
# lp_npm_outdated / lp_pip_outdated / lp_count live before the helpers block
awk '/^lp_npm_outdated\(\)/{f=1} /^# ---- root-owned stage helpers ----/{f=0} f' "$SCRIPT" >> "$EXTRACT"
cat > "$T/bin/sudo" <<'EOF'
#!/usr/bin/env bash
echo "SUDO $*" >> "$T/calls"
for a in "$@"; do grep -Fxq -- "$a" "$T/fail" 2>/dev/null && exit 1; done
exit 0
EOF
cat > "$T/bin/npm" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  root) cat "$T/npmroot" ;;
  outdated) cat "$T/npm_outdated.json"; exit 1 ;;
  *) echo "NPM_USER $*" >> "$T/calls" ;;
esac
EOF
cat > "$T/bin/node" <<'EOF'
#!/usr/bin/env bash
exec "$REAL_PY" -c 'import json,sys; print("\n".join(json.loads(sys.stdin.read().strip() or "{}").keys()))'
EOF
cat > "$T/bin/python3" <<'EOF'
#!/usr/bin/env bash
if [[ "$1" == -m && "$2" == pip ]]; then
  case "$3" in
    --version) echo "pip 99" ;;
    list) cat "$T/pip_outdated.json" ;;
    show) cat "$T/show/${@: -1}" 2>/dev/null || exit 1 ;;
    install) echo "PIP_USER $*" >> "$T/calls" ;;
  esac
  exit 0
fi
exec "$REAL_PY" "$@"
EOF
cat > "$T/bin/rpm" <<'EOF'
#!/usr/bin/env bash
if [[ "$1" == -qf ]]; then grep -Fxq -- "$2" "$T/rpm_owned" 2>/dev/null; exit $?; fi
if [[ "$1" == -q && "$2" == --whatprovides ]]; then grep -Fxq -- "$3" "$T/rpm_prov" 2>/dev/null; exit $?; fi
exit 1
EOF
chmod +x "$T/bin/"*
export T REAL_PY

reset_fx() {
    chmod -R u+w "${T:?}/root" 2>/dev/null; rm -rf "${T:?}/root" "${T:?}/show"; mkdir -p "$T/root" "$T/show"
    : > "$T/calls"; : > "$T/fail"; : > "$T/rpm_owned"; : > "$T/rpm_prov"
    echo '{}' > "$T/npm_outdated.json"; echo '[]' > "$T/pip_outdated.json"
    echo "$T/root" > "$T/npmroot"
}
npm_pkg() { mkdir -p "$T/root/$1"; [[ "${2:-}" == ro ]] && chmod 555 "$T/root/$1"; return 0; }
set_npm_outdated() { "$REAL_PY" -c 'import json,sys; print(json.dumps({n:{} for n in sys.argv[1:]}))' "$@" > "$T/npm_outdated.json"; }
set_pip_outdated() { "$REAL_PY" -c 'import json,sys; print(json.dumps([{"name":n,"version":"1","latest_version":"2"} for n in sys.argv[1:]]))' "$@" > "$T/pip_outdated.json"; }
pip_show() { printf 'Name: %s\nLocation: %s\nFiles:\n  %s\n' "$1" "$2" "$3" > "$T/show/$1"; }
run_stage() {
    ( PATH="$T/bin:$PATH"; set -euo pipefail; source "$EXTRACT"
      problems=0; lp_externally_managed() { return 1; }
      lp_root_stage; echo "problems=$problems" ) 2>&1
}
calls() { cat "$T/calls"; }
# language_packages (user-level stage) extracted too; root stage stubbed out.
awk '/^language_packages\(\)/{f=1} f{print} f&&/^}/{exit}' "$SCRIPT" > "$T/lpuser.sh"
run_user() {
    ( PATH="$T/bin:$PATH"; set -euo pipefail; source "$EXTRACT"; source "$T/lpuser.sh"
      problems=0; lp_root_stage() { :; }; lp_externally_managed() { return 1; }
      language_packages; echo "problems=$problems" ) 2>&1
}

if [[ $(id -u) -eq 0 ]]; then echo "  skip root-owned stage tests (running as root defeats the -w check)"; else
reset_fx; npm_pkg rootpkg ro; npm_pkg userpkg
set_npm_outdated rootpkg userpkg
out=$(run_stage)
check "npm root-owned pkg -> exact sudo npm update -g -- pkg" 'grep -Fxq "SUDO npm update -g -- rootpkg" <<<"$(calls)"'
check "npm user-writable pkg is not escalated" '! grep -q userpkg <<<"$(calls)"'

reset_fx; npm_pkg "x;y" ro; set_npm_outdated 'x;y' '--evil' '@scope/ok'; npm_pkg @scope/ok ro
out=$(run_stage)
check "npm invalid name -> [SKIP], no sudo for it" 'grep -q "\[SKIP\] npm invalid package name: x;y" <<<"$out" && ! grep -Fq "x;y" <<<"$(calls)" && ! grep -Fq -- "--evil" <<<"$(calls)"'
check "npm scoped valid name still escalated" 'grep -Fxq "SUDO npm update -g -- @scope/ok" <<<"$(calls)"'

reset_fx; L=/usr/local/lib/python3.14/site-packages
pip_show plainpkg "$L" "plainpkg/__init__.py"; set_pip_outdated plainpkg
out=$(run_stage)
check "pip /usr/local not dnf-owned -> sudo pip install --upgrade" 'grep -Fxq "SUDO python3 -m pip install --upgrade -- plainpkg" <<<"$(calls)"'
check "summary line printed" 'grep -Fq "root-owned: upgraded 1, skipped 0 (dnf-owned/shadow/invalid/system), failed 0" <<<"$out"'
check "before/after counts printed" 'grep -q "pip root-owned stage: outdated BEFORE: 1" <<<"$out" && grep -q "outdated AFTER" <<<"$out"'

reset_fx; pip_show ownedpkg "$L" "ownedpkg/__init__.py"; echo "$L/ownedpkg/__init__.py" > "$T/rpm_owned"; set_pip_outdated ownedpkg
out=$(run_stage)
check "pip dnf-owned file -> skipped, no sudo" 'grep -q "\[SKIP\] pip ownedpkg: dnf-owned" <<<"$out" && ! grep -q SUDO <<<"$(calls)"'

reset_fx; pip_show My_Shadow.Pkg "$L" "x/__init__.py"; echo "python3dist(my-shadow-pkg)" > "$T/rpm_prov"; set_pip_outdated My_Shadow.Pkg
out=$(run_stage)
check "pip shadowing a python3dist (normalised name) -> skipped, no sudo" 'grep -q "would shadow" <<<"$out" && ! grep -q SUDO <<<"$(calls)"'

reset_fx; pip_show userpip "/home/u/.local/lib/python3.14/site-packages" "userpip/__init__.py"; set_pip_outdated userpip
out=$(run_stage)
check "pip in ~/.local -> no sudo (left to the --user stage)" '! grep -q SUDO <<<"$(calls)"'

reset_fx; pip_show 'bad;pkg' "$L" a; pip_show goodpkg "$L" "g/__init__.py"; set_pip_outdated 'bad;pkg' goodpkg
out=$(run_stage)
check "pip invalid name -> [SKIP], no sudo for it" 'grep -q "\[SKIP\] pip invalid package name: bad;pkg" <<<"$out" && ! grep -Fq "bad;pkg" <<<"$(calls)"'

S=/usr/lib64/python3.14/site-packages
reset_fx; pip_show PyAudio "$S" "PyAudio.py"; set_pip_outdated PyAudio
out=$(run_stage)
check "pip system-managed (/usr/lib64) -> [SKIP] system-managed, no sudo" 'grep -q "\[SKIP\] pip PyAudio: system-managed ($S)" <<<"$out" && ! grep -q SUDO <<<"$(calls)"'
check "system-managed counted as skipped" 'grep -Fq "root-owned: upgraded 0, skipped 1 (dnf-owned/shadow/invalid/system), failed 0" <<<"$out"'

reset_fx; pip_show PyAudio "$S" "PyAudio.py"; set_pip_outdated PyAudio
out=$(run_user)
check "user stage: system-managed pkg -> [SKIP], no pip install" 'grep -q "\[SKIP\] pip PyAudio: system-managed" <<<"$out" && ! grep -q PIP_USER <<<"$(calls)"'
check "user stage: system-managed pkg is not a failure/problem" '! grep -q "\[FAIL\]" <<<"$out" && grep -q "problems=0" <<<"$out"'

reset_fx; pip_show userpip "$HOME/.local/lib/python3.14/site-packages" "userpip/__init__.py"; set_pip_outdated userpip
out=$(run_user)
check "user stage: ~/.local pkg still goes through pip install --user" 'grep -Fxq "PIP_USER -m pip install --user --upgrade userpip" <<<"$(calls)"'
out=$(run_stage)
check "root stage: \$HOME pkg silently left to the user stage" '! grep -q "system-managed" <<<"$out" && ! grep -q SUDO <<<"$(calls)"'

reset_fx; pip_show large "$L" "large/first.py"; for ((i=0;i<6000;i++)); do printf '  large/file%05d.py\n' "$i" >> "$T/show/large"; done
echo "$L/large/first.py" > "$T/rpm_owned"; set_pip_outdated large
out=$(run_stage); rc=$?
check "large pip show parses location and first file without SIGPIPE" '[[ $rc -eq 0 ]] && grep -q "pip large: dnf-owned" <<<"$out" && grep -q "problems=0" <<<"$out" && ! grep -q SUDO <<<"$(calls)"'

reset_fx; pip_show optpkg /opt/python/site-packages x; set_pip_outdated optpkg
out=$(run_stage)
check "root stage: /opt location is neutrally skipped" 'grep -Fq "unmanaged location (/opt/python/site-packages), not touched" <<<"$out" && ! grep -q SUDO <<<"$(calls)"'
out=$(run_user)
check "user stage: /opt location is neutrally skipped" 'grep -Fq "unmanaged location (/opt/python/site-packages), not touched" <<<"$out" && ! grep -q PIP_USER <<<"$(calls)"'

reset_fx; npm_pkg a1 ro; npm_pkg a2 ro; echo a1 > "$T/fail"; set_npm_outdated a1 a2
pip_show p1 "$L" "p1/x"; pip_show p2 "$L" "p2/x"; echo p1 >> "$T/fail"; set_pip_outdated p1 p2
out=$(run_stage)
check "one failure does not stop the others (npm + pip)" 'grep -Fxq "SUDO npm update -g -- a2" <<<"$(calls)" && grep -Fxq "SUDO python3 -m pip install --upgrade -- p2" <<<"$(calls)"'
check "failures reported, counted, stage returns 0" 'grep -q "\[FAIL\] sudo npm update -g -- a1" <<<"$out" && grep -q "upgraded 2, skipped 0 (dnf-owned/shadow/invalid/system), failed 2" <<<"$out" && grep -q "problems=1" <<<"$out"'
fi

check "lp_root_stage is called only from language_packages (opt-in gated)" \
  '[[ $(grep -c "^    lp_root_stage$" "$SCRIPT") -eq 1 ]] && grep -q "LANGUAGE_PACKAGES -eq 1" "$SCRIPT"'
check "no --break-system-packages in a pip command" '! grep -E "pip install.*--break-system-packages" "$SCRIPT" | grep -vq "^ *#"'

# ---- MeshCentral gate (mesh_gate), run against PATH shims ----
# Healthy = the NEW instance owns 4433 (no stray instance on 4435), the public page has no
# X-Frame-Options, allows framing by our own origin, and sets no SameSite=None cookie without Secure.
MG="$T/mesh"; mkdir -p "$MG/bin" "$MG/home/.config/systemd/user"
awk '/^mesh_gate\(\)/{f=1} f{print} f&&/^}/{exit}' "$SCRIPT" > "$MG/fn.sh"
check "mesh_gate is defined in the script" '[[ -s $MG/fn.sh ]]'
cat > "$MG/bin/systemctl" <<'EOS'
#!/usr/bin/env bash
[[ "$*" == *"is-active"* ]] && { [[ -f $MG/inactive ]] && exit 3; exit 0; }
exit 0
EOS
cat > "$MG/bin/distrobox" <<'EOS'
#!/usr/bin/env bash
cat "$MG/ports"
EOS
cat > "$MG/bin/curl" <<'EOS'
#!/usr/bin/env bash
cat "$MG/headers"
EOS
cat > "$MG/bin/sleep" <<'EOS'
#!/usr/bin/env bash
exit 0
EOS
chmod +x "$MG/bin/"*
mesh_fx() {  # $1 = listening-ports text, $2 = response-headers text
  printf '%s\n' "$1" > "$MG/ports"; printf '%s\n' "$2" > "$MG/headers"
  : > "$MG/home/.config/systemd/user/meshcentral.service"
}
GOOD_H=$'HTTP/2 200\r\ncontent-security-policy: default-src \'none\'; frame-ancestors \'self\' https://romerotechsolutions.com\r\nset-cookie: xid=e30=; path=/; samesite=lax; httponly\r\n'
GOOD_P=$'LISTEN 0 511 *:4433\nLISTEN 0 511 *:4434\nLISTEN 0 511 *:1024'
run_mesh() { MG="$MG" HOME="$MG/home" PATH="$MG/bin:$PATH" bash -c 'problems=0; source "$MG/fn.sh"; mesh_gate; echo "problems=$problems"' 2>&1; }
rm -f "$MG/inactive"
mesh_fx "$GOOD_P" "$GOOD_H"; out=$(run_mesh)
check "mesh_gate: healthy MeshCentral adds no problem" '[[ $out == *"problems=0"* && $out == *"MeshCentral"* ]]'
mesh_fx $'LISTEN 0 511 *:4433\nLISTEN 0 511 *:4435' "$GOOD_H"; out=$(run_mesh)
check "mesh_gate: stray instance on 4435 is a problem" '[[ $out == *"problems=1"* && $out == *"4435"* ]]'
mesh_fx $'LISTEN 0 511 *:4435' "$GOOD_H"; out=$(run_mesh)
check "mesh_gate: nothing on 4433 is a problem" '[[ $out == *"problems=1"* && $out == *"4433"* ]]'
mesh_fx "$GOOD_P" $'HTTP/2 200\r\nx-frame-options: sameorigin\r\nset-cookie: xid=e30=; samesite=lax\r\n'; out=$(run_mesh)
check "mesh_gate: X-Frame-Options present is a problem" '[[ $out == *"problems=1"* && $out == *"X-Frame-Options"* ]]'
mesh_fx "$GOOD_P" $'HTTP/2 200\r\ncontent-security-policy: default-src none\r\nset-cookie: xid=e30=; samesite=lax\r\n'; out=$(run_mesh)
check "mesh_gate: no frame-ancestors policy is a problem" '[[ $out == *"problems=1"* && $out == *"frame-ancestors"* ]]'
mesh_fx "$GOOD_P" $'HTTP/2 200\r\ncontent-security-policy: frame-ancestors \'self\' https://romerotechsolutions.com\r\nset-cookie: xid=e30=; path=/; samesite=none; httponly\r\n'; out=$(run_mesh)
check "mesh_gate: SameSite=None without Secure is a problem" '[[ $out == *"problems=1"* && $out == *"SameSite"* ]]'
rm -f "$MG/home/.config/systemd/user/meshcentral.service"; out=$(run_mesh)
check "mesh_gate: no MeshCentral unit on this host -> skipped, no problem" '[[ $out == *"problems=0"* ]]'
mesh_fx "$GOOD_P" "$GOOD_H"; : > "$MG/inactive"; out=$(run_mesh)
check "mesh_gate: unit exists but not running is a problem" '[[ $out == *"problems=1"* ]]'
rm -f "$MG/inactive"
check "mesh_gate is called after every health_gate call" '[[ $(grep -c "^    health_gate$" "$SCRIPT") -eq $(grep -c "^    mesh_gate$" "$SCRIPT") ]]'

echo "passed=$PASS failed=$FAIL"
[[ $FAIL -eq 0 ]]
