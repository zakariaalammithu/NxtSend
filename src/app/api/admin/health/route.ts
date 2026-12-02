import { NextResponse } from "next/server";
import {
  getEnvPresence,
  getSystemHealth,
  resolveAdminGate,
} from "@/lib/admin/platform-server";
import { createAdminClient } from "@/lib/supabase/server";
import { isConfiguredValue } from "@/lib/env";

export const dynamic = "force-dynamic";

/**
 * SEC-16 — applied-migration check.
 *
 * The audit-log leak (migration 021) exists only as a repo file
 * until the owner applies it live, and nothing in the app proved
 * the live migration state. This probe checks what PostgREST can
 * observe: migration 039's `current_user_suspended()` function is
 * callable via RPC, so a successful call proves 039 is applied
 * (and a PGRST202 "function not found" proves it is not). Migration
 * 021's fix is a SELECT-policy change, which is NOT observable
 * through PostgREST from this route — the service role bypasses RLS
 * (so it always sees the rows) and no non-admin session exists here
 * to test the policy against. It is therefore reported as
 * "unverifiable" with the exact manual query the owner must run
 * with a plain (non-admin) account.
 */
export type MigrationCheckStatus = "applied" | "missing" | "unverifiable" | "unknown";

async function checkAppliedMigrations(): Promise<{
  migration039: { status: MigrationCheckStatus; detail: string };
  migration021: { status: MigrationCheckStatus; detail: string };
}> {
  const admin = createAdminClient();
  if (!admin) {
    return {
      migration039: {
        status: "unknown",
        detail: "Service role is not configured (demo mode) — migration state cannot be checked.",
      },
      migration021: {
        status: "unknown",
        detail: "Service role is not configured (demo mode) — migration state cannot be checked.",
      },
    };
  }

  let migration039: { status: MigrationCheckStatus; detail: string };
  try {
    const { error } = await admin.rpc("current_user_suspended");
    if (!error) {
      migration039 = {
        status: "applied",
        detail: "Migration 039 is applied: current_user_suspended() exists and is callable.",
      };
    } else if (
      typeof error.message === "string" &&
      (error.message.includes("current_user_suspended") ||
        (error as { code?: string }).code === "PGRST202")
    ) {
      migration039 = {
        status: "missing",
        detail: "Migration 039 is NOT applied: current_user_suspended() does not exist. Apply supabase/migrations/039_security_hardening_p0.sql in the SQL Editor.",
      };
    } else {
      migration039 = {
        status: "unknown",
        detail: `Migration 039 state could not be determined: ${error.message}`,
      };
    }
  } catch (err) {
    migration039 = {
      status: "unknown",
      detail: `Migration 039 state could not be determined: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return {
    migration039,
    migration021: {
      status: "unverifiable",
      detail:
        "Migration 021 (audit_logs SELECT, admin-only platform rows) cannot be verified from this route: the service role bypasses RLS and no non-admin session is available here. Verify manually with a plain signed-in account: SELECT * FROM audit_logs WHERE workspace_id IS NULL must return zero rows. The policy must be named \"audit: workspace members and platform admins can select\" (check: SELECT policyname FROM pg_policies WHERE tablename = 'audit_logs').",
    },
  };
}

/**
 * GET /api/admin/health — Admin → System → System Health (+ the env
 * presence matrix reused by Development Diagnostics and Configure
 * Secrets). The overall verdict comes from aggregateHealth(): a
 * failed REQUIRED check can never yield "Healthy". Env data is names
 * + presence booleans only — values never leave the server.
 */
export async function GET() {
  const gate = await resolveAdminGate();
  if ("response" in gate) return gate.response;

  try {
    const summary = await getSystemHealth(gate.mode);
    const migrations = await checkAppliedMigrations();
    // SEC-20: startup/health flag while the bootstrap secret is
    // still set. The secret can re-mint a super_admin after the
    // first is removed (the consumed-marker in the bootstrap route
    // now blocks that), but leaving it set is still a standing risk:
    // remove it from the environment once bootstrap is done.
    const bootstrapSecretSet = isConfiguredValue(
      process.env.ADMIN_BOOTSTRAP_SECRET
    );
    return NextResponse.json({
      mode: gate.mode,
      ...summary,
      migrations,
      bootstrapSecret: {
        stillSet: bootstrapSecretSet,
        warning: bootstrapSecretSet
          ? "ADMIN_BOOTSTRAP_SECRET is still set. Remove it from the environment now that bootstrap is done — the secret can re-mint a super_admin (the consumed-marker blocks a second use, but the secret itself should not linger)."
          : "ADMIN_BOOTSTRAP_SECRET is not set.",
      },
      env: getEnvPresence(),
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[Admin] Health check failed:", err);
    return NextResponse.json(
      { error: "Failed to run health checks" },
      { status: 500 }
    );
  }
}
