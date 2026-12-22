#!/usr/bin/env bash
# host-dr-restore.sh — verify and restore a fedora-hades-canyon DR backup.
#
# Real copies live in romero-tech-solutions/scripts/ and ~/bin (not symlinks:
# either copy must work alone if the other disk fails).
#
# Usage:
#   host-dr-restore [TARGET] [--dry-run] [--apply SECTION]
#     TARGET      mount point holding host-backups/fedora-hades-canyon (default /mnt/storage)
#     --dry-run   verify only: checksum every file in manifest.sha256 and report
#                 per-section restore readiness. Changes nothing. Exit nonzero if
#                 anything is missing or corrupt.
#     --apply all|SECTION  perform the restore (asks before each destructive step).
#                 Sections: secrets, boxes, vms, units, scripts, configs, files

set -euo pipefail

TARGET="${1:-/mnt/storage}"
MODE="dry-run"; APPLY="none"
for arg in "$@"; do
    case "$arg" in
        --dry-run) MODE="dry-run" ;;
        --apply) MODE="apply-pending" ;;
        all|secrets|boxes|vms|units|scripts|configs|files) APPLY="$arg"; MODE="apply" ;;
        "$TARGET") ;;
        -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
        *) echo "Unknown option: $arg" >&2; exit 2 ;;
    esac
done
[ "$MODE" = "apply-pending" ] && { echo "--apply needs a section: all|secrets|boxes|vms|units|scripts|configs|files" >&2; exit 2; }

ROOT="$TARGET/host-backups/fedora-hades-canyon"
[ -d "$ROOT" ] || { echo "backup tree not found at $ROOT" >&2; exit 1; }

pass=0; fail=0
check() { # check <label> <command...>
    local label="$1"; shift
    if "$@" >/dev/null 2>&1; then echo "  OK   $label"; pass=$((pass+1));
    else echo "  FAIL $label"; fail=$((fail+1)); fi
}

echo "== backup tree: $ROOT =="
[ "$MODE" = "dry-run" ] && echo "--dry-run: verifying, changing nothing"

# manifest itself
if [ -f "$ROOT/manifest.sha256" ]; then
    echo "-- manifest.sha256:"
    (cd "$ROOT" && sha256sum -c manifest.sha256 > /tmp/dr-restore-check.log 2>&1) \
        && echo "  OK   all $(wc -l < "$ROOT/manifest.sha256") files verify" \
        && pass=$((pass+1)) \
        || { echo "  FAIL manifest mismatches:"; grep -v ': OK$' /tmp/dr-restore-check.log | head; fail=$((fail+1)); }
else
    echo "  FAIL manifest.sha256 missing"; fail=$((fail+1))
fi

echo "-- sections:"
check "README runbook" test -f "$ROOT/README.md"
check "inventory manifests" test -f "$ROOT/inventory/distrobox-list.txt"
nbox=$(($(grep -c '|' "$ROOT/inventory/distrobox-list.txt" 2>/dev/null || echo 1) - 1))
ntar=$(ls "$ROOT"/distroboxes/*.tar.zst 2>/dev/null | wc -l)
[ "$ntar" -ge "$((nbox-1))" ] && { echo "  OK   distrobox tarballs ($ntar for ~$nbox boxes)"; pass=$((pass+1)); } \
    || { echo "  FAIL distrobox tarballs ($ntar for ~$nbox boxes)"; fail=$((fail+1)); }
check "postgres dumps" ls "$ROOT"/podman-volumes/*.sql.zst
check "VM images" ls "$ROOT"/vms/*/*.vbox
check "scripts archive" test -f "$ROOT/scripts-bin/home-bin.tar.zst"
check "units" ls "$ROOT"/systemd-user/*.service
check "secrets bundle" ls "$ROOT"/secrets/secrets-*.gpg
check "muse/claude configs" test -d "$ROOT/configs"
check "app file trees" test -d "$ROOT/files"
check "operator docs" test -f "$ROOT/docs/RESTORE.md"

echo "-- result: $pass OK, $fail FAIL"
[ "$MODE" = "dry-run" ] && exit $((fail > 0))

# ---- apply mode ----
confirm() { echo -n "Apply '$1'? [y/N] "; read -r a; [ "$a" = "y" ]; }
STAGE=/tmp/dr-restore; mkdir -p "$STAGE"

do_secrets() {
    confirm "decrypt secrets to $STAGE" || return 0
    # Newest bundle wins; older dated ones stay as history.
    latest=$(ls -t "$ROOT"/secrets/secrets-*.gpg 2>/dev/null | head -n1)
    [ -n "$latest" ] || { echo "  FAIL no secrets bundle found"; return 0; }
    # NOTE: list-packets exits 2 on pubkey bundles in a no-tty context (it
    # tries to decrypt the data packet), so under pipefail a piped grep is
    # poisoned and the bundle gets misclassified as a passphrase bundle.
    # Capture the listing with || true, grep the capture (same fix as
    # host-dr-backup.sh).
    if grep -q ":pubkey enc packet:" <<<"$(gpg --list-packets "$latest" 2>/dev/null || true)"; then
        # Public-key bundle (nightly job): needs the backup private key.
        # On a brand-new machine the home folder has no keys yet — import
        # first from the separate USB stick, then re-run this section.
        echo "  public-key bundle: using $latest"
        if gpg --decrypt --batch --yes "$latest" 2>/dev/null | tar -x -C "$STAGE"; then
            echo "decrypted under $STAGE/secrets — copy into place, fix perms (ssh 0700/0600), then shred $STAGE"
        else
            echo "  FAIL cannot decrypt — the backup private key is not in this keyring."
            echo "  On a fresh machine, import it from this same drive first:"
            echo "    gpg --import $ROOT/gpg-key/hades-backup-private.asc"
            echo "  (or from your separate USB copy, if you made one)"
            echo "  then re-run with --apply secrets."
        fi
    else
        echo -n "Secrets passphrase: "; read -rs P; echo
        if gpg -d --batch --yes --passphrase "$P" "$latest" 2>/dev/null | tar -x -C "$STAGE"; then
            echo "decrypted under $STAGE/secrets — copy into place, fix perms (ssh 0700/0600), then shred $STAGE"
        else
            echo "  FAIL wrong passphrase or corrupt bundle."
        fi
        unset P
    fi
}
do_boxes() {
    confirm "recreate distroboxes (podman import per tarball)" || return 0
    while read -r name image; do
        [ -z "$name" ] && continue
        podman import "$ROOT/distroboxes/${name}.tar.zst" "restore/${name}:latest" \
            && distrobox create -n "$name" -i "restore/${name}:latest" \
            && echo "  OK   $name" || echo "  FAIL $name (see README for manual path)"
    done < <(awk -F'|' 'NR>1{gsub(/ /,"",$2); gsub(/ /,"",$4); print $2" "$4}' "$ROOT/inventory/distrobox-list.txt")
}
do_vms() {
    confirm "register VirtualBox VMs" || return 0
    for vbox in "$ROOT"/vms/*/*.vbox; do
        VBoxManage registervm "$vbox" && echo "  OK   $vbox" || echo "  FAIL $vbox (fix paths, retry)"
    done
}
do_units() {
    confirm "install user systemd units" || return 0
    cp -f "$ROOT"/systemd-user/* ~/.config/systemd/user/
    systemctl --user daemon-reload
    echo "units installed — enable per inventory/user-units-enabled.txt, apps before cloudflared"
}
do_scripts() {
    confirm "restore scripts-bin repos" || return 0
    cp -a "$ROOT"/scripts-bin/* ~/ 2>/dev/null || true
    echo "repos copied — recreate ~/bin links per scripts-bin/symlink-targets.txt"
}
do_configs() {
    confirm "restore muse/claude/app configs (non-secret)" || return 0
    cp -a "$ROOT"/configs/muse-settings/. "$HOME/.config/muse/" 2>/dev/null || true
    cp -a "$ROOT"/configs/claude/. "$HOME/.claude/" 2>/dev/null || true
    echo "configs restored — credentials stay in the secrets bundle until you place them"
}
do_files() {
    confirm "restore app file trees (uploads, PDFs) over live data dirs" || return 0
    for proj in "$ROOT"/files/*/; do
        [ -d "$proj" ] || continue
        name=$(basename "$proj")
        for sub in "$proj"*/; do
            [ -d "$sub" ] || continue
            base=$(basename "$sub")
            dest=""
            case "$name/$base" in
                worship-setlist/pdfs) dest="$HOME/worship-setlist/data/pdfs/" ;;
                romero-tech-solutions/uploads) dest="$HOME/romero-tech-solutions/backend/uploads/" ;;
                funder-finder/uploads) dest="$HOME/funder-finder/backend/uploads/" ;;
                tampa-re-investor/uploads) dest="$HOME/tampa-re-investor/backend/uploads/" ;;
                ZenithGrid/uploads) dest="$HOME/ZenithGrid/backend/uploads/" ;;
                meshcentral/data) dest="$HOME/meshcentral/meshcentral-data/" ;;
                family-tree/downloads) dest="$HOME/family-tree-downloads/" ;;
                family-tree/backups) dest="$HOME/.config/familytree-backups/" ;;
                family-tree/release) dest="$HOME/family-tree-current/" ;;
                road-plan) dest="$HOME/road-plan/" ;;
                saltavidas/backups) dest="$HOME/saltavidas-backups/" ;;
                zenithgrid/backend-backups) dest="$HOME/ZenithGrid/backend/backups/" ;;
                authentik/media) dest="$HOME/authentik/media/" ;;
                authentik/custom-templates) dest="$HOME/authentik/custom-templates/" ;;
                authentik/redis-data) dest="$HOME/authentik/redis-data/" ;;
                zenithgrid/repo-backups) dest="$HOME/ZenithGrid/backups/" ;;
                *) echo "  SKIP unknown tree: $name/$base (copy manually)"; continue ;;
            esac
            mkdir -p "$dest"
            rsync -aH --delete "$sub" "$dest" \
                && echo "  OK   $name/$base" || echo "  FAIL $name/$base (retry manually)"
        done
    done
}

case "$APPLY" in
    all) do_secrets; do_boxes; do_vms; do_units; do_scripts; do_configs; do_files ;;
    secrets) do_secrets ;; boxes) do_boxes ;; vms) do_vms ;;
    units) do_units ;; scripts) do_scripts ;; configs) do_configs ;; files) do_files ;;
esac
echo "apply '$APPLY' finished — follow README.md for anything flagged FAIL/manual"
