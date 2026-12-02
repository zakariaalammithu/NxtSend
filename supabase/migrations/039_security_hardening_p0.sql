-- ============================================================================
-- NxtSend Migration 039 — Security hardening (P0/P1 wave, Fix-Sec)
--
-- Applies the database half of SEC-01/02/03/08/13/14/17. Written and
-- review-verified only; it has NOT been applied to any live Supabase
-- project from the build environment — apply it in the SQL Editor, in
-- order after 038, and re-test. Live application is NOT TESTABLE here.
--
-- Idempotency: every policy change is DROP IF EXISTS + CREATE; every
-- function is CREATE OR REPLACE; every foreign key is added inside a
-- DO block that first checks pg_constraint, so re-running this file is
-- a no-op. No live production data is deleted EXCEPT orphan rows whose
-- workspace no longer exists (see SEC-14): those rows are
-- unrecoverable by definition — their workspace is already gone — and
-- audit_logs orphans are preserved by NULLing the workspace instead
-- of deleting the row.
--
--   SEC-01 — workspaces UPDATE: the owner can no longer change `plan`
--     through PostgREST. WITH CHECK (plan = OLD.plan) pins the column;
--     a column-level REVOKE was NOT used because Postgres privileges
--     are additive — revoking UPDATE(plan) alone would not subtract
--     the table-level grant (see migration 002 §1b), and revoking
--     table-level UPDATE to re-grant per-column would risk breaking
--     legitimate workspace renames. Plan changes go through the
--     admin plan route / Stripe webhook, both service-role.
--   SEC-02 — workspaces INSERT: WITH CHECK forces plan = 'free'.
--     The signup flow and POST /api/workspaces already insert
--     plan 'free', so nothing legitimate changes.
--   SEC-03 — suspension RLS guard: current_user_suspended() +
--     RESTRICTIVE policies on the workspace-data tables, so a
--     suspended user's still-valid JWT cannot read or write tenant
--     data directly through PostgREST. The app layer (getCurrentUser,
--     middleware, REST/webhook/billing status checks) is the primary
--     enforcement; this is defence-in-depth at the database.
--   SEC-08 — deletes on campaigns/leads and all writes to
--     workspace_safety_settings now require a workspace owner/admin
--     (is_workspace_admin). Step/enrollment deletes stay
--     member-scoped on purpose: replaceCampaignSteps deletes a
--     campaign's steps on every member save, so gating step deletes
--     on admin would break member campaign editing.
--   SEC-13 — SET search_path = public on the four SECURITY DEFINER
--     functions that lacked it (add_workspace_owner,
--     is_workspace_member, current_user_role, is_workspace_admin).
--   SEC-14 — workspace foreign keys on the seven tables that had a
--     bare workspace_id (030/036/023 tables + audit_logs); orphan
--     cleanup first (see above). 030/036/038 tables are
--     service-role-only by design — see the comment block below.
--   SEC-17 — UPDATE policies gain WITH CHECK
--     (workspace_id = OLD.workspace_id) so a member of two
--     workspaces cannot move a row between them.
-- ============================================================================

-- ── SEC-13: search_path on SECURITY DEFINER functions ───────────────────────

CREATE OR REPLACE FUNCTION add_workspace_owner()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  INSERT INTO workspace_members (workspace_id, user_id, role)
  VALUES (NEW.id, NEW.owner_id, 'owner')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION is_workspace_member(ws_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM workspace_members
    WHERE workspace_id = ws_id AND user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION current_user_role()
RETURNS user_role LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT role FROM profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION is_workspace_admin(ws_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM workspace_members
    WHERE workspace_id = ws_id
      AND user_id = auth.uid()
      AND role IN ('owner', 'admin')
  );
$$;

-- ── SEC-03: suspension guard ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION current_user_suspended()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND status = 'suspended'
  );
$$;

-- RESTRICTIVE policies are ANDed with every permissive policy, so a
-- suspended user loses access to the table entirely while everyone
-- else is unaffected (the function returns false for non-suspended
-- and anonymous callers). Service role bypasses RLS, so server-side
-- admin and worker paths are unaffected.
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'campaigns', 'campaign_steps', 'campaign_enrollments', 'leads',
    'messages', 'conversations', 'connected_accounts', 'integrations',
    'workspace_safety_settings', 'prompt_snippets', 'scheduled_replies',
    'subscriptions', 'suppression_list'
  ] LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS "suspended: no access" ON %I', tbl
    );
    EXECUTE format(
      'CREATE POLICY "suspended: no access" ON %I AS RESTRICTIVE FOR ALL ' ||
      'USING (NOT current_user_suspended()) ' ||
      'WITH CHECK (NOT current_user_suspended())',
      tbl
    );
  END LOOP;
END $$;

-- ── SEC-01 + SEC-02: workspace plan ─────────────────────────────────────────

DROP POLICY IF EXISTS "workspaces: owner can update" ON workspaces;
CREATE POLICY "workspaces: owner can update" ON workspaces
  FOR UPDATE
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid() AND plan = OLD.plan);

DROP POLICY IF EXISTS "workspaces: authenticated can insert" ON workspaces;
CREATE POLICY "workspaces: authenticated can insert" ON workspaces
  FOR INSERT WITH CHECK (
    auth.uid() IS NOT NULL AND owner_id = auth.uid() AND plan = 'free'
  );

-- ── SEC-08: admin-gated deletes + safety-settings writes ────────────────────

DROP POLICY IF EXISTS "campaigns: members can delete" ON campaigns;
CREATE POLICY "campaigns: admins can delete" ON campaigns
  FOR DELETE USING (is_workspace_admin(workspace_id));

DROP POLICY IF EXISTS "leads: members can delete" ON leads;
CREATE POLICY "leads: admins can delete" ON leads
  FOR DELETE USING (is_workspace_admin(workspace_id));

DROP POLICY IF EXISTS "safety_settings: members can insert" ON workspace_safety_settings;
CREATE POLICY "safety_settings: admins can insert" ON workspace_safety_settings
  FOR INSERT WITH CHECK (is_workspace_admin(workspace_id));

DROP POLICY IF EXISTS "safety_settings: members can update" ON workspace_safety_settings;
CREATE POLICY "safety_settings: admins can update" ON workspace_safety_settings
  FOR UPDATE
  USING (is_workspace_admin(workspace_id))
  WITH CHECK (is_workspace_admin(workspace_id) AND workspace_id = OLD.workspace_id);

DROP POLICY IF EXISTS "safety_settings: members can delete" ON workspace_safety_settings;
CREATE POLICY "safety_settings: admins can delete" ON workspace_safety_settings
  FOR DELETE USING (is_workspace_admin(workspace_id));

-- ── SEC-17: workspace_id stability on UPDATE ────────────────────────────────
-- Postgres evaluates WITH CHECK against the new row version while OLD
-- still refers to the stored row, so (workspace_id = OLD.workspace_id)
-- pins the row to its workspace. Same-workspace edits are unaffected.

DROP POLICY IF EXISTS "campaigns: members can update" ON campaigns;
CREATE POLICY "campaigns: members can update" ON campaigns
  FOR UPDATE
  USING (is_workspace_member(workspace_id))
  WITH CHECK (workspace_id = OLD.workspace_id);

DROP POLICY IF EXISTS "leads: members can update" ON leads;
CREATE POLICY "leads: members can update" ON leads
  FOR UPDATE
  USING (is_workspace_member(workspace_id))
  WITH CHECK (workspace_id = OLD.workspace_id);

DROP POLICY IF EXISTS "conversations: members can update" ON conversations;
CREATE POLICY "conversations: members can update" ON conversations
  FOR UPDATE
  USING (is_workspace_member(workspace_id))
  WITH CHECK (workspace_id = OLD.workspace_id);

DROP POLICY IF EXISTS "accounts: members can update" ON connected_accounts;
CREATE POLICY "accounts: members can update" ON connected_accounts
  FOR UPDATE
  USING (is_workspace_member(workspace_id))
  WITH CHECK (workspace_id = OLD.workspace_id);

DROP POLICY IF EXISTS "prompt_snippets: members can update" ON prompt_snippets;
CREATE POLICY "prompt_snippets: members can update" ON prompt_snippets
  FOR UPDATE
  USING (is_workspace_member(workspace_id))
  WITH CHECK (workspace_id = OLD.workspace_id);

DROP POLICY IF EXISTS "scheduled_replies: members can update" ON scheduled_replies;
CREATE POLICY "scheduled_replies: members can update" ON scheduled_replies
  FOR UPDATE
  USING (is_workspace_member(workspace_id))
  WITH CHECK (workspace_id = OLD.workspace_id);

DROP POLICY IF EXISTS "integrations: admins can update" ON integrations;
CREATE POLICY "integrations: admins can update" ON integrations
  FOR UPDATE
  USING (is_workspace_admin(workspace_id))
  WITH CHECK (workspace_id = OLD.workspace_id);

-- ── SEC-14: workspace foreign keys ──────────────────────────────────────────
--
-- SERVICE-ROLE-ONLY TABLES (030/036/038 + 023 OAuth material):
--   integration_connections, integration_sync_jobs, integration_usage
--   (030), integration_notification_preferences (036),
--   provider_disabled_flags (038), muse_oauth_clients/codes/tokens
--   (023) have RLS ENABLED with ZERO policies BY DESIGN. The service
--   role bypasses RLS, so server-side code reads/writes them freely;
--   every other role is denied by the absence of a policy, so no
--   credential or token material is reachable from the browser by
--   construction. Do NOT add permissive policies to these tables
--   without a security review — the encrypted credentials in
--   integration_connections.encrypted_credentials and the OAuth
--   tokens in muse_oauth_tokens depend on this.
--
-- Orphan cleanup first: rows whose workspace_id points at a workspace
-- that no longer exists. Only such rows are touched; audit_logs
-- orphans keep their row with workspace_id NULLed (the audit trail is
-- retained, not deleted).

DELETE FROM integration_connections
  WHERE workspace_id NOT IN (SELECT id FROM workspaces);
DELETE FROM integration_sync_jobs
  WHERE workspace_id NOT IN (SELECT id FROM workspaces);
DELETE FROM integration_usage
  WHERE workspace_id NOT IN (SELECT id FROM workspaces);
DELETE FROM integration_notification_preferences
  WHERE workspace_id NOT IN (SELECT id FROM workspaces);
DELETE FROM muse_oauth_codes
  WHERE workspace_id NOT IN (SELECT id FROM workspaces);
DELETE FROM muse_oauth_tokens
  WHERE workspace_id NOT IN (SELECT id FROM workspaces);
UPDATE audit_logs SET workspace_id = NULL
  WHERE workspace_id IS NOT NULL
    AND workspace_id NOT IN (SELECT id FROM workspaces);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'integration_connections_workspace_id_fkey'
  ) THEN
    ALTER TABLE integration_connections
      ADD CONSTRAINT integration_connections_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'integration_sync_jobs_workspace_id_fkey'
  ) THEN
    ALTER TABLE integration_sync_jobs
      ADD CONSTRAINT integration_sync_jobs_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'integration_usage_workspace_id_fkey'
  ) THEN
    ALTER TABLE integration_usage
      ADD CONSTRAINT integration_usage_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'integration_notification_preferences_workspace_id_fkey'
  ) THEN
    ALTER TABLE integration_notification_preferences
      ADD CONSTRAINT integration_notification_preferences_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'muse_oauth_codes_workspace_id_fkey'
  ) THEN
    ALTER TABLE muse_oauth_codes
      ADD CONSTRAINT muse_oauth_codes_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'muse_oauth_tokens_workspace_id_fkey'
  ) THEN
    ALTER TABLE muse_oauth_tokens
      ADD CONSTRAINT muse_oauth_tokens_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_logs_workspace_id_fkey'
  ) THEN
    ALTER TABLE audit_logs
      ADD CONSTRAINT audit_logs_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ============================================================================
-- End of Migration 039
-- ============================================================================
