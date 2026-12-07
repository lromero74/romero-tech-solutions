-- 108_agent_rdp_ready.sql
-- Linux/Wayland "RDP-ready" heartbeat fields. The agent (optional fields,
-- older agents send none and COALESCE keeps prior values) reports whether
-- an RDP server is listening and Tailscale is up, plus its Tailscale
-- address/name. The dashboard derives rdpReady from these and offers an
-- .rdp download instead of the consent-prompt-gated native Wayland path.
--
-- Companion code:
--   backend/utils/rdpReady.js                 (validators + derivation)
--   backend/routes/agents/registration.js     (heartbeat write + broadcast)
--   backend/routes/agents/devices.js          (list/detail rdpReady, rdpHost)
--   backend/routes/remoteControl.js           (POST /agents/:id/rdp/file)
--
-- Rollback:
--   ALTER TABLE agent_devices
--     DROP COLUMN IF EXISTS rdp_listening,
--     DROP COLUMN IF EXISTS tailscale_up,
--     DROP COLUMN IF EXISTS tailscale_ip,
--     DROP COLUMN IF EXISTS tailscale_name;

ALTER TABLE agent_devices
  ADD COLUMN IF NOT EXISTS rdp_listening boolean,
  ADD COLUMN IF NOT EXISTS tailscale_up boolean,
  ADD COLUMN IF NOT EXISTS tailscale_ip text,
  ADD COLUMN IF NOT EXISTS tailscale_name text;
