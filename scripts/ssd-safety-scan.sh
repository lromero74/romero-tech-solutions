#!/usr/bin/env bash
set -euo pipefail

DEVICE="/dev/sda"
EXECUTE=false
BADBLOCKS=false

usage() {
  echo "Usage: sudo $0 [--execute] [--badblocks]"
  echo
  echo "Default is dry-run."
  echo "--execute    Actually run checks"
  echo "--badblocks  Also run read-only badblocks scan"
}

confirm() {
  read -rp "$1 Type YES to continue: " answer
  [[ "$answer" == "YES" ]]
}

run_cmd() {
  echo
  echo "+ $*"
  if [[ "$EXECUTE" == true ]]; then
    eval "$@"
  else
    echo "[dry-run] skipped"
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --execute)
      EXECUTE=true
      shift
      ;;
    --badblocks)
      BADBLOCKS=true
      shift
      ;;
    --help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1"
      usage
      exit 1
      ;;
  esac
done

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo."
  exit 1
fi

if [[ ! -b "$DEVICE" ]]; then
  echo "$DEVICE does not exist."
  exit 1
fi

echo "Target disk: $DEVICE"
echo "Mode: $([[ "$EXECUTE" == true ]] && echo EXECUTE || echo DRY-RUN)"
echo

echo "Disk identity:"
lsblk -o NAME,SIZE,TYPE,FSTYPE,LABEL,MOUNTPOINTS,MODEL,SERIAL,TRAN,ROTA "$DEVICE"

echo
echo "Btrfs mounts found on $DEVICE:"
findmnt -rn -t btrfs -o TARGET,SOURCE,FSTYPE,OPTIONS | grep "^/" || true

echo
echo "WARNING:"
echo "- This does NOT use ext4 bad block marking."
echo "- Btrfs uses scrub/checksums instead."
echo "- If SMART or scrub reports real errors, back up and replace the SSD."
echo

confirm "Continue?" || exit 1

echo
echo "Installing required tools..."
run_cmd "dnf install -y smartmontools btrfs-progs"

echo
echo "SMART health summary:"
run_cmd "smartctl -H '$DEVICE' || true"

echo
echo "Full SMART report:"
run_cmd "smartctl -a '$DEVICE' || true"

echo
confirm "Start SMART long self-test on $DEVICE?" || exit 1
run_cmd "smartctl -t long '$DEVICE' || true"

echo
echo "Btrfs scrub step:"
echo "This checks Btrfs checksums and attempts repair only if redundancy exists."

BTRFS_MOUNTS="$(findmnt -rn -t btrfs -o TARGET,SOURCE | awk -v dev="$DEVICE" '$2 ~ dev {print $1}' || true)"

if [[ -z "$BTRFS_MOUNTS" ]]; then
  echo "No mounted Btrfs filesystems found directly under $DEVICE."
  echo "Showing all Btrfs mounts instead:"
  findmnt -t btrfs
else
  echo "$BTRFS_MOUNTS"
fi

confirm "Run Btrfs scrub on detected Btrfs mount(s)?" || exit 1

if [[ -n "$BTRFS_MOUNTS" ]]; then
  while read -r mountpoint; do
    [[ -z "$mountpoint" ]] && continue
    run_cmd "btrfs scrub start -Bd '$mountpoint'"
    run_cmd "btrfs scrub status '$mountpoint'"
  done <<< "$BTRFS_MOUNTS"
else
  echo "No Btrfs mountpoints detected for $DEVICE. Skipping scrub."
fi

if [[ "$BADBLOCKS" == true ]]; then
  echo
  echo "Read-only badblocks scan can take a long time."
  echo "This does not repair Btrfs. It only looks for unreadable blocks."
  confirm "Run read-only badblocks scan on $DEVICE?" || exit 1

  OUT="./badblocks-$(basename "$DEVICE")-$(date +%Y%m%d-%H%M%S).txt"
  run_cmd "badblocks -sv '$DEVICE' | tee '$OUT'"
fi

echo
echo "Done."
echo
echo "Later, check SMART test result with:"
echo "sudo smartctl -a $DEVICE"
