-- 102_escalation_steps.sql
-- Alert escalation chains. alert_escalation_policies (migration 048) never had the `escalation_steps`
-- column that alertEscalationService reads, so escalation by policy has never run. This adds it and
-- derives editable steps from each policy's existing columns.
--
--   (a) escalation_steps JSONB NOT NULL DEFAULT '[]' (must be a JSON array).
--       Step shape: {"order": n, "wait_minutes": m, "escalate_to_roles": ["<role name>", ...],
--                    "notify_email": bool, "notify_sms": bool, "notify_websocket": bool}
--       order 1 fires at trigger_after_minutes; step n>1 fires wait_minutes after step n-1.
--   (b) BACKFILL (only policies whose steps are still '[]', so re-running changes nothing and never
--       overwrites admin edits). Mapping, per policy:
--         * N = clamp(max_escalations, 1, 10) steps, order 1..N
--         * step 1 wait_minutes = 0; steps 2..N wait_minutes = clamp(escalation_interval_minutes, 0, 10080)
--           (max_escalations + escalation_interval_minutes mean "notify, then re-notify the same
--           recipients every interval", so every step carries the same roles; no new recipients invented)
--         * escalate_to_roles = names (roles.name) of escalate_to_role_ids, sorted by name; a policy
--           whose role ids resolve to no role keeps '[]' (nothing to notify)
--         * notify_email = use_email, notify_sms = use_sms (NULL -> the 048 column default, true);
--           notify_websocket = true (in-app dashboard ping, guarantees every step has a channel).
--         * escalate_to_employee_ids and use_phone_call were never read by the service and are not mapped.
--       The default policy (30 min, manager+executive, max 2, interval 30) becomes:
--         step 1 @30 min, step 2 @60 min, both to executive+manager by email/SMS/dashboard.
--   (c) system_settings 'alert_escalation' {"enabled": false}: MASTER SWITCH seeded OFF. While off the
--       service sends nothing (same as before this migration), so deploying cannot suddenly email staff.
--       Staff turn it on with manage.alert_rules.enable (migration 099) in Alert History.
-- Idempotent. Companion code: backend/services/escalationSteps.js, alertEscalationService.js,
-- alertRuleSettings.js, routes/admin/alertRules.js, routes/admin/escalationPolicyHandlers.js,
-- src/components/admin/EscalationPolicyEditorModal.tsx, AlertRuleSwitches.tsx.
--
-- ROLLBACK:
--   DELETE FROM system_settings WHERE setting_key = 'alert_escalation';
--   ALTER TABLE alert_escalation_policies DROP CONSTRAINT IF EXISTS alert_escalation_policies_steps_is_array;
--   ALTER TABLE alert_escalation_policies DROP COLUMN IF EXISTS escalation_steps;

BEGIN;

ALTER TABLE alert_escalation_policies
  ADD COLUMN IF NOT EXISTS escalation_steps JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'alert_escalation_policies_steps_is_array') THEN
    ALTER TABLE alert_escalation_policies
      ADD CONSTRAINT alert_escalation_policies_steps_is_array CHECK (jsonb_typeof(escalation_steps) = 'array');
  END IF;
END $$;

UPDATE alert_escalation_policies p
   SET escalation_steps = d.steps,
       updated_at = NOW()
  FROM (
    SELECT p2.id,
           jsonb_agg(
             jsonb_build_object(
               'order', n,
               'wait_minutes', CASE WHEN n = 1 THEN 0
                                    ELSE LEAST(GREATEST(COALESCE(p2.escalation_interval_minutes, 30), 0), 10080) END,
               'escalate_to_roles', rn.names,
               'notify_email', COALESCE(p2.use_email, true),
               'notify_sms', COALESCE(p2.use_sms, true),
               'notify_websocket', true
             ) ORDER BY n
           ) AS steps
      FROM alert_escalation_policies p2
     CROSS JOIN LATERAL (
             SELECT to_jsonb(array_agg(r.name ORDER BY r.name)) AS names
               FROM roles r
              WHERE r.id = ANY(p2.escalate_to_role_ids)
           ) rn
     CROSS JOIN LATERAL generate_series(1, LEAST(GREATEST(COALESCE(p2.max_escalations, 1), 1), 10)) AS n
     WHERE p2.escalation_steps = '[]'::jsonb
       AND rn.names IS NOT NULL
     GROUP BY p2.id
  ) d
 WHERE p.id = d.id
   AND p.escalation_steps = '[]'::jsonb;

INSERT INTO system_settings (setting_key, setting_value, setting_type, description)
VALUES (
  'alert_escalation',
  '{"enabled": false}'::jsonb,
  'alerts',
  'Alert escalation master switch: enabled runs escalation policies (emails/SMS staff). Default off.'
)
ON CONFLICT (setting_key) DO NOTHING;

COMMIT;
