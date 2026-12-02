-- ============================================================================
-- NxtSend Migration 040 — Workspace team, invites, login/error events
-- Run AFTER 038_provider_disabled_flags.sql.
--
-- Why (repair wave Fix-Team — RBAC-04/05/06/08, AUTH-02, ADM-02/06):
--   * Team members were hardcoded fiction and invite/remove were
--     local-state only. This adds a real `workspace_invites` table
--     (token-hash + expiry, accept writes `workspace_members`) so the
--     invite flow is server-side and auditable.
--   * No login history or error log existed. `login_events` records
--     sign-ins (written server-side on first authenticated dashboard
--     load; see POST /api/workspaces/session-events) and
--     `error_events` persists server errors for the admin viewer.
--   * Admin workspace suspension needs a status column on workspaces.
--
-- Workspace resolution (RBAC-05, documented choice): the app resolves
-- the active workspace deterministically as the EARLIEST-created
-- membership (ORDER BY workspaces.created_at), unless the caller has
-- explicitly switched workspaces (the switch is validated server-side
-- and remembered client-side). There is deliberately NO
-- `active_workspace_id` column on profiles: a stored pointer can go
-- stale (workspace deleted / membership revoked) and would need a
-- second source of truth; ORDER BY created_at is always consistent
-- with the membership rows themselves.
--
-- Admin user-list "plan" (RBAC-08, documented rule): the plan shown
-- for a user is the plan of their EARLIEST-owned workspace
-- (ORDER BY workspaces.created_at). The query in
-- src/lib/admin/records.ts must order by created_at for this to hold.
--
-- Access model:
--   * workspace_invites: workspace members can read their workspace's
--     invites; only owner/admin members can create/revoke them. The
--     accept endpoint runs with the service role (it must read the
--     token hash for a user who is not yet a member).
--   * login_events / error_events: SYSTEM tables, RLS enabled with NO
--     client policies — the browser can neither read nor write them.
--     Only the service role (server routes) touches them, exactly like
--     billing_events / audit_logs inserts.
--   * workspaces.status: 'active' | 'suspended'. Suspended is set by
--     admins; route-level write-blocking for suspended workspaces is a
--     follow-up (see the admin workspaces API) — this migration only
--     adds the flag, it does not change any existing policy.
--
-- Safety: every statement is IF NOT EXISTS / OR REPLACE / guarded, so
-- re-running this migration is a no-op. Nothing here deletes data.
-- STATUS: written, not yet applied to any live Supabase project from
-- this environment; apply in the SQL Editor after 038 and re-test.
-- ============================================================================

-- ── Workspaces: suspension flag (ADM-02) ────────────────────────────────────
ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended'));

-- ── Workspace invites (RBAC-04) ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS workspace_invites (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email        TEXT        NOT NULL,
  role         TEXT        NOT NULL CHECK (role IN ('admin', 'member')) DEFAULT 'member',
  -- SHA-256 hex of the single-use token. The raw token is shown to the
  -- inviter exactly once and never stored; only the hash is persisted.
  token_hash   TEXT        NOT NULL UNIQUE,
  expires_at   TIMESTAMPTZ NOT NULL,
  invited_by   UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  accepted_at  TIMESTAMPTZ,
  status       TEXT        NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One pending invite per (workspace, email): re-inviting revokes the old
-- one first (the route does this); the index keeps duplicates impossible.
CREATE UNIQUE INDEX IF NOT EXISTS idx_invites_pending_unique
  ON workspace_invites (workspace_id, email)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_invites_workspace
  ON workspace_invites (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invites_token_hash
  ON workspace_invites (token_hash);

ALTER TABLE workspace_invites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "invites: members can select" ON workspace_invites;
CREATE POLICY "invites: members can select" ON workspace_invites
  FOR SELECT USING (is_workspace_member(workspace_id));

DROP POLICY IF EXISTS "invites: owner/admin can manage" ON workspace_invites;
CREATE POLICY "invites: owner/admin can manage" ON workspace_invites
  FOR ALL USING (
    EXISTS (
      SELECT 1 FROM workspace_members
      WHERE workspace_id = workspace_invites.workspace_id
        AND user_id = auth.uid()
        AND role IN ('owner', 'admin')
    )
  );

-- ── Login events (AUTH-02) ──────────────────────────────────────────────────
-- event is 'login' | 'logout' | 'session_revoked' |
-- 'password_reset_requested'. One row per sign-in (the write path
-- dedupes repeat loads within 10 minutes); ip/user_agent are recorded
-- for the admin Sessions view only and are never shown to other users.
CREATE TABLE IF NOT EXISTS login_events (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID        NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  workspace_id UUID        REFERENCES workspaces(id) ON DELETE CASCADE,
  event        TEXT        NOT NULL,
  ip           TEXT,
  user_agent   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_login_events_user
  ON login_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_events_created
  ON login_events (created_at DESC);

ALTER TABLE login_events ENABLE ROW LEVEL SECURITY;
-- No client policies on purpose: service role only.

-- ── Error events (ADM-06) ───────────────────────────────────────────────────
-- Persisted server errors for the admin error-log viewer. `source` is
-- the route/module that caught the error (e.g. 'api/admin/plan');
-- `details` carries structured context (never secrets).
CREATE TABLE IF NOT EXISTS error_events (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID        REFERENCES profiles(id) ON DELETE SET NULL,
  workspace_id UUID        REFERENCES workspaces(id) ON DELETE CASCADE,
  source       TEXT        NOT NULL,
  message      TEXT        NOT NULL,
  details      JSONB       NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_error_events_created
  ON error_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_events_source
  ON error_events (source, created_at DESC);

ALTER TABLE error_events ENABLE ROW LEVEL SECURITY;
-- No client policies on purpose: service role only.
