-- 095_trusted_device_token.sql
--
-- Trusted devices are now identified by a SERVER-ISSUED random token kept in an
-- HttpOnly cookie, not by the client-computed browser fingerprint (which changed on every
-- browser update / monitor change / timezone change and was forgeable by anyone who knew
-- the victim's password and browser type).
--
-- Only the sha256 hex digest of the token is stored (never the raw token).
-- device_fingerprint stays (NOT NULL, still used for the UPSERT key and the device list UI).
-- Legacy rows have device_token_hash NULL and therefore no longer skip MFA; users re-trust once.
--
-- Companion code: backend/utils/trustedDeviceUtils.js, backend/routes/trustedDevices.js,
-- backend/routes/auth/session.js, backend/routes/auth/magicLink.js, backend/server.js (check-pre-auth).

ALTER TABLE trusted_devices
  ADD COLUMN IF NOT EXISTS device_token_hash VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS idx_trusted_devices_token_hash
  ON trusted_devices (device_token_hash)
  WHERE device_token_hash IS NOT NULL;
