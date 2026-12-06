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

echo "passed=$PASS failed=$FAIL"
[[ $FAIL -eq 0 ]]
