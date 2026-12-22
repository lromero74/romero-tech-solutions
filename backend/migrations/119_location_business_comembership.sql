-- 119_location_business_comembership.sql
-- A service location belongs to exactly one business, but nothing in the
-- database enforced that an agent's service_location_id stays inside the
-- agent's own business. A device moved between businesses kept its old
-- location and the dashboard showed another business's address
-- (Louie Romero's devices rendering "Romero Tech Solutions - Headquarters").
-- API guards now reject mismatches (LOCATION_BUSINESS_MISMATCH), and this
-- migration adds the defense that direct-SQL writes can't bypass:
--
--   1. A trigger on agent_devices that rejects any insert/update linking a
--      location from a different business (a composite FK can't be used:
--      its ON DELETE SET NULL would null out business_id too).
--   2. A partial unique index allowing at most one headquarters location
--      per business (the admin list previously picked an arbitrary one).
--
-- Prod was verified clean before writing this (no multi-HQ business, no
-- cross-business device/location link), so both apply without a backfill.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS trg_agent_devices_location_biz ON agent_devices;
--   DROP FUNCTION IF EXISTS enforce_location_business_match();
--   DROP INDEX IF EXISTS uq_service_locations_one_hq;
--
-- Companion code:
--   backend/routes/agents/devices.js      (PATCH + token creation guards)
--   backend/routes/agents/registration.js (consume-time guard)
--   backend/routes/agents/trial.js        (convert guard, heartbeat co-update)

BEGIN;

-- 1. Co-membership trigger. Fires only when the linked location or the
--    business changes; NULL locations (devices without one) always pass.
CREATE OR REPLACE FUNCTION enforce_location_business_match()
RETURNS trigger AS $$
DECLARE
  loc_biz uuid;
BEGIN
  IF NEW.service_location_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT business_id INTO loc_biz
  FROM service_locations
  WHERE id = NEW.service_location_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'service location % does not exist', NEW.service_location_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF loc_biz IS DISTINCT FROM NEW.business_id THEN
    RAISE EXCEPTION 'service location % belongs to a different business', NEW.service_location_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_agent_devices_location_biz ON agent_devices;
CREATE TRIGGER trg_agent_devices_location_biz
  BEFORE INSERT OR UPDATE OF service_location_id, business_id ON agent_devices
  FOR EACH ROW
  EXECUTE FUNCTION enforce_location_business_match();

-- 2. At most one headquarters location per business.
CREATE UNIQUE INDEX IF NOT EXISTS uq_service_locations_one_hq
  ON service_locations (business_id)
  WHERE is_headquarters = true;

COMMIT;
