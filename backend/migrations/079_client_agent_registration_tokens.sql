-- Migration 079: Let signed-in clients mint agent registration tokens for their own business
-- Purpose: agent_registration_tokens.created_by is NOT NULL REFERENCES employees(id), so a
--   client (users row) cannot create a token. Make created_by nullable, add
--   created_by_user_id (-> users) and require that at least one creator is recorded.
--   A partial index supports the per-user reuse lookup and per-business cap check.
-- Companion code: backend/routes/client/agentRegistration.js (POST /api/client/agent-registration/tokens)
-- Consumers of created_by (registration.js, trial.js) copy it into agent_devices.created_by;
--   verify agent_devices.created_by is nullable before relying on self-service tokens.
-- Idempotent: safe to re-run.
-- Created: 2026-12-05

ALTER TABLE agent_registration_tokens ALTER COLUMN created_by DROP NOT NULL;

ALTER TABLE agent_registration_tokens
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agent_registration_tokens_has_creator'
      AND conrelid = 'agent_registration_tokens'::regclass
  ) THEN
    ALTER TABLE agent_registration_tokens
      ADD CONSTRAINT agent_registration_tokens_has_creator
      CHECK (created_by IS NOT NULL OR created_by_user_id IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_agent_reg_tokens_created_by_user_unused
  ON agent_registration_tokens (created_by_user_id)
  WHERE is_used = false;
