#!/usr/bin/env bash
set -euo pipefail

MOUNTPOINT="${1:-/}"
OUT="btrfs-step1-summary-$(date +%Y%m%d-%H%M%S).txt"

echo "Writing summary to: $OUT"

{
  echo "===== BTRFS STEP 1 SUMMARY ====="
  echo "Date: $(date)"
  echo "Host: $(hostname)"
  echo "Mountpoint: $MOUNTPOINT"
  echo

  echo "===== Filesystem / mount info ====="
  findmnt "$MOUNTPOINT"
  echo
  findmnt -t btrfs
  echo

  echo "===== Btrfs filesystem usage ====="
  sudo btrfs filesystem usage "$MOUNTPOINT" 2>&1 || true
  echo

  echo "===== Btrfs device stats ====="
  sudo btrfs device stats "$MOUNTPOINT" 2>&1 || true
  echo

  echo "===== Btrfs scrub status, detailed ====="
  sudo btrfs scrub status -d "$MOUNTPOINT" 2>&1 || true
  echo

  echo "===== Kernel Btrfs messages, summarized ====="
  sudo journalctl -k --no-pager 2>/dev/null \
    | grep -iE 'btrfs|checksum|csum|corrupt|uncorrect|read error|write error|i/o error|device error|parent transid|failed' \
    | tail -n 250 || true
  echo

  echo "===== Most important Btrfs error lines only ====="
  sudo journalctl -k --no-pager 2>/dev/null \
    | grep -iE 'btrfs.*(error|warn|checksum|csum|corrupt|uncorrect|failed|read error|write error|i/o error|device)' \
    | tail -n 120 || true
  echo

  echo "===== SMART short health for likely backing disk(s) ====="
  findmnt -rn -o SOURCE "$MOUNTPOINT" \
    | while read -r src; do
        disk="/dev/$(lsblk -no PKNAME "$src" 2>/dev/null | head -n1)"
        if [[ "$disk" != "/dev/" && -b "$disk" ]]; then
          echo "--- $disk ---"
          sudo smartctl -H "$disk" 2>&1 || true
          sudo smartctl -A "$disk" 2>&1 \
            | grep -E 'Reallocated|Runtime_Bad|Uncorrectable|CRC|Wear|Power_On|Program_Fail|Erase_Fail|Used_Rsvd|Media|Error' || true
          echo
        fi
      done

  echo "===== END SUMMARY ====="
} | tee "$OUT"

echo
echo "Done."
echo "Send me this file or paste the contents:"
echo "$OUT"
