-- Patch-scan honesty: distinguish "scanned, genuinely clean" from "scan
-- unknown". A fresh agent (cold cache) or a failing scan used to store
-- zeros, flipping devices to "up to date / no restart needed" on the
-- dashboard. patch_scan_ok=false rows carry the last-known values forward
-- instead; NULL preserves legacy behavior for older agents without the flag.
ALTER TABLE agent_metrics ADD COLUMN IF NOT EXISTS patch_scan_ok BOOLEAN;
ALTER TABLE agent_metrics ADD COLUMN IF NOT EXISTS patch_scan_at TIMESTAMPTZ;
