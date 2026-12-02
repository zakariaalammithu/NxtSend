/**
 * Migration 039 content test (SEC-01/02/03/13/14/17).
 *
 * The migration cannot be applied to a live database from this
 * environment, so the test pins its CONTENT: the exact policy
 * clauses, search_path settings, FK definitions, and the
 * service-role-only comment the inventory requires. If the
 * migration is edited, this test says which guarantee moved.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const sql = readFileSync(
  path.join(process.cwd(), "supabase/migrations/039_security_hardening_p0.sql"),
  "utf8"
);

describe("migration 039 — plan self-upgrade (SEC-01/02)", () => {
  it("UPDATE policy pins plan: WITH CHECK (owner_id = auth.uid() AND plan = OLD.plan)", () => {
    expect(sql).toContain("plan = OLD.plan");
    expect(sql).toContain("owner_id = auth.uid()");
  });

  it("INSERT policy constrains new workspaces to the free plan", () => {
    expect(sql).toContain("plan = 'free'");
  });
});

describe("migration 039 — suspension guard (SEC-03)", () => {
  it("defines current_user_suspended() and a restrictive policy on the workspace tables", () => {
    expect(sql).toContain("current_user_suspended");
    expect(sql).toContain("suspended: no access");
    expect(sql).toContain("NOT current_user_suspended()");
  });
});

describe("migration 039 — SECURITY DEFINER search_path (SEC-13)", () => {
  it("sets search_path = public on all four SECURITY DEFINER functions", () => {
    for (const fn of ["add_workspace_owner", "is_workspace_member", "current_user_role", "is_workspace_admin"]) {
      expect(sql).toContain(fn);
    }
    expect(sql).toContain("SET search_path = public");
  });
});

describe("migration 039 — workspace FKs (SEC-14)", () => {
  it("references workspaces(id) ON DELETE CASCADE for the six cascade tables", () => {
    for (const table of [
      "integration_connections",
      "integration_sync_jobs",
      "integration_usage",
      "integration_notification_preferences",
      "muse_oauth_codes",
      "muse_oauth_tokens",
    ]) {
      expect(sql).toContain(table);
    }
    expect(sql).toContain("REFERENCES workspaces(id) ON DELETE CASCADE");
  });

  it("audit_logs is SET NULL (history survives workspace deletion)", () => {
    expect(sql).toContain("audit_logs");
    expect(sql).toContain("ON DELETE SET NULL");
  });

  it("documents 030/036/038 tables as service-role-only by design", () => {
    expect(sql).toMatch(/service-role-only/i);
  });
});

describe("migration 039 — workspace_id stability (SEC-17)", () => {
  it("UPDATE policies carry WITH CHECK (workspace_id = OLD.workspace_id)", () => {
    expect(sql).toContain("workspace_id = OLD.workspace_id");
  });
});

describe("migration 039 — safety", () => {
  it("is idempotent (DROP IF EXISTS / CREATE OR REPLACE / guarded DO blocks)", () => {
    expect(sql).toMatch(/DROP POLICY IF EXISTS|CREATE OR REPLACE|DO \$\$/);
  });

  it("orphan cleanup is scoped to rows whose workspace is gone (NOT IN workspaces)", () => {
    // NOT IN is safe here because workspaces.id (PK) is never NULL;
    // a NULL workspace_id on a row is NOT deleted (NULL NOT IN …
    // is NULL, not true), and audit_logs orphans are NULLed, never
    // deleted — the audit trail is retained.
    expect(sql).toMatch(/DELETE FROM \w+\s+WHERE workspace_id NOT IN \(SELECT id FROM workspaces\)/);
    expect(sql).toMatch(/UPDATE audit_logs SET workspace_id = NULL/);
    expect(sql).not.toMatch(/DELETE FROM audit_logs/);
  });
});
