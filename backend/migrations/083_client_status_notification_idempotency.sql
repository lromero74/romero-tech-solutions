-- 083: one client status email per (service_request_id, event)
--
-- Companion code: backend/services/clientStatusNotifications.js
-- (notifyClientOfEvent claims a row in workflow_notification_log with
--  INSERT ... ON CONFLICT DO NOTHING RETURNING id before sending).
--
-- Partial unique index limited to the client-status trigger events
-- ('client_status_<event>'), so pre-existing rows (employee notifications,
-- retries) are unaffected and the index build cannot hit existing duplicates.
-- Idempotent: safe to run more than once.

CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_log_client_status
  ON workflow_notification_log (service_request_id, trigger_event)
  WHERE trigger_event LIKE 'client_status\_%';
