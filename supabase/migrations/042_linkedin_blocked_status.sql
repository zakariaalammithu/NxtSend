-- ============================================================================
-- Migration 042 — add 'blocked' to campaign_step_executions.status
-- ============================================================================
-- Why (LNK-01 / LNK-18): the executor holds LinkedIn steps whose
-- provider is unavailable (or whose action has no adapter
-- capability) in a first-class BLOCKED state instead of consuming
-- them as `skipped`. The status CHECK from migration 010 enumerates
-- ('sending', 'sent', 'simulated', 'skipped', 'stopped', 'executed',
-- 'failed') and would reject a 'blocked' execution row, so the CHECK
-- must admit it.
--
-- The 010 CHECK is an unnamed inline constraint, so Postgres gave it
-- a generated name (campaign_step_executions_status_check) — the DO
-- block below drops whatever CHECK mentions `status IN` on the
-- table, then re-adds a named constraint covering all eight
-- statuses. Nothing else changes: no data is rewritten, and the
-- no-provider blocked path in the executor writes NO execution row
-- at all — 'blocked' rows exist only for a dispatch the provider
-- refused after claiming.
--
-- Non-destructive, additive only. Apply AFTER migration 010; if 010
-- has not been applied the DO blocks below no-op.
--
-- Renumbered from 039 to 042 during the repair cleanup pass:
-- 039 is the security-hardening migration (Fix-Sec) and 040/041 are
-- the workspace/team and campaign-steps-tx migrations, so this file
-- takes the next free number. Content unchanged.
--
-- STATUS: written, not applied. Apply in the Supabase SQL Editor
-- and re-test.
-- ============================================================================

-- Drop the 010 status CHECK (whatever Postgres named it).
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname, conrelid::regclass AS tbl
    FROM pg_constraint
    WHERE contype = 'c'
      AND conrelid = 'campaign_step_executions'::regclass
      AND pg_get_constraintdef(oid) LIKE '%status IN%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
  END LOOP;
END $$;

-- Re-add, named, covering all eight statuses — only when the table
-- and column exist (i.e. migration 010 was applied).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'campaign_step_executions' AND column_name = 'status'
  ) THEN
    ALTER TABLE campaign_step_executions
      ADD CONSTRAINT campaign_step_executions_status_check
      CHECK (status IN (
        'sending', 'sent', 'simulated', 'skipped',
        'stopped', 'executed', 'failed', 'blocked'
      ));
  END IF;
END $$;
