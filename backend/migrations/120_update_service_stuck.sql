-- 120_update_service_stuck.sql
-- The agent raises update_service_stuck when its OS patch scanner has
-- timed out repeatedly (macOS: softwareupdate hangs because the update
-- daemon is wedged, and SIP blocks every recovery path — only a reboot
-- clears it). The dashboard needs the per-tick flag to tell "update
-- service stuck, reboot the Mac" apart from a generic unknown scan.
-- NULL preserves legacy behavior for older agents without the flag.
ALTER TABLE agent_metrics ADD COLUMN IF NOT EXISTS update_service_stuck BOOLEAN;

-- Companion code:
--   backend/routes/agents/registration.js (metrics ingest, $84)
--   backend/routes/agents/devices.js        (list + detail selects)
--   backend/services/fleetReportService.js  (fleet rollup)
--   src/services/agentService.ts            (AgentMetric type)
--   src/components/admin/...               (stuck badge)
--
-- Rollback:
--   ALTER TABLE agent_metrics DROP COLUMN IF EXISTS update_service_stuck;
