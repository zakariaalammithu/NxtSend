import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/server-auth";
import { loadAdminUserRecords } from "@/lib/admin/records";
import { createAdminClient } from "@/lib/supabase/server";
import { userStatusSchema, readValidatedJsonBody } from "@/lib/validation";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/users/status  { userId, status: "active" | "suspended" }
 *
 * The reference admin mutation. Enforcement chain:
 *  1. requireAdminApi() verifies the caller's profile role server-side
 *     (admin/super_admin, from the profiles row — never from the request).
 *  2. An admin cannot suspend themselves, and only a super_admin can
 *     change a super_admin's status.
 *  3. The update runs through the service-role client (profiles.status is
 *     not client-writable — migration 002 revokes it and guards it with a
 *     trigger), and an audit_logs entry is written for the action.
 *
 * SEC-03: suspension takes effect immediately, not at the target's
 * next sign-in. (a) The status route revokes the target's GoTrue
 * sessions (best-effort — see the note at the signOut call). (b)
 * getCurrentUser() resolves a suspended account to null and the
 * middleware signs the session out, so server surfaces refuse them
 * at once. (c) Migration 039's RESTRICTIVE RLS guard blocks direct
 * PostgREST access with a still-valid JWT. The JWT itself is
 * stateless and lives until its own expiry (GoTrue default 1h); no
 * application code can invalidate an already-issued access token
 * other than by revoking its refresh-token family, which is what
 * the signOut call below does.
 */
export async function POST(request: NextRequest) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;
  const { caller } = gate;

  // SEC-07: strict zod validation — unknown fields, non-UUID userId,
  // any status other than active/suspended → 400.
  const parsed = await readValidatedJsonBody(request, userStatusSchema);
  if (!parsed.ok) return parsed.response;
  const { userId, status } = parsed.data;

  if (userId === caller.id && status === "suspended") {
    return NextResponse.json(
      { error: "You cannot suspend your own account" },
      { status: 400 }
    );
  }

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }

  // Load the target first: existence check + super_admin protection.
  const { data: target, error: targetError } = await admin
    .from("profiles")
    .select("id, email, role")
    .eq("id", userId)
    .single();

  if (targetError || !target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  if (target.role === "super_admin" && caller.role !== "super_admin") {
    return NextResponse.json(
      { error: "Only a super_admin can change a super_admin's status" },
      { status: 403 }
    );
  }

  const { error: updateError } = await admin
    .from("profiles")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", userId);

  if (updateError) {
    console.error("[Admin] Status update failed:", updateError);
    return NextResponse.json(
      { error: "Failed to update user status" },
      { status: 500 }
    );
  }

  // SEC-03: revoke the target's live sessions when suspending.
  // auth-js 2.118 types admin.signOut(jwt) as taking a JWT, and the
  // admin does not hold the target's JWT — but GoTrue's admin logout
  // also accepts a user id when called with the service-role key
  // (Supabase's own session-revocation guidance invokes
  // admin.signOut(user_id, "global") to mark the user's sessions
  // revoked in auth.sessions and invalidate their refresh tokens).
  // This call is therefore BEST-EFFORT: a failure is logged loudly
  // and never fails the suspension, because the suspension itself
  // is already enforced by getCurrentUser()/middleware/RLS (see the
  // header comment). If the live GoTrue rejects the user-id form,
  // the target's access token still stops working at every app
  // surface and at the DB, and expires on its own within the hour.
  // Owner verification (NOT TESTABLE here): suspend a signed-in
  // user, then confirm their session is gone from auth.sessions.
  if (status === "suspended") {
    const { error: signOutError } = await admin.auth.admin.signOut(userId, "global");
    if (signOutError) {
      console.error(
        "[Admin] Session revocation for suspended user failed (suspension itself is still enforced by getCurrentUser/middleware/RLS):",
        signOutError.message
      );
    }
  }

  // Audit trail (service-role insert — the only client of audit_logs
  // besides the bootstrap route). Best-effort: the mutation has committed,
  // so a failed audit write is logged loudly server-side rather than
  // failing the request after the fact.
  const { error: auditError } = await admin.from("audit_logs").insert({
    actor_id: caller.id,
    action: status === "suspended" ? "USER_SUSPEND" : "USER_ACTIVATE",
    resource: `user:${userId}`,
    metadata: {
      email: target.email,
      status,
      actor_email: caller.email,
      timestamp: new Date().toISOString(),
    },
  });
  if (auditError) {
    console.error("[Admin] Audit log write failed:", auditError);
  }

  const users = await loadAdminUserRecords(admin);
  const updated = users.find((u) => u.id === userId);
  return NextResponse.json({ user: updated ?? null });
}

// Block other methods
export async function GET() {
  return NextResponse.json({ error: "Method not allowed" }, { status: 405 });
}
