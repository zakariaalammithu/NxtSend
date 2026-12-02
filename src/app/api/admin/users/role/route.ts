import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/server-auth";
import { createAdminClient } from "@/lib/supabase/server";
import { insertAuditLog } from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { userRoleSchema } from "@/lib/validation/schemas";
import type { UserRole } from "@/types";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/users/role { userId, role } (ADM-01).
 *
 * Rules:
 *  - Caller must be an admin (requireAdminApi); a suspended caller
 *    is already refused by the gate.
 *  - Any change that touches admin/super_admin on either side
 *    (promoting TO admin/super_admin, or demoting FROM them) requires
 *    a super_admin caller. A plain admin can therefore only no-op a
 *    `user` → `user` change; everything else is 403 for them.
 *  - Nobody can change their OWN role (self-demotion — and
 *    self-promotion — are both blocked; a super_admin demoting
 *    themselves could lock the platform out of super-admin access).
 *  - Every change is audited (USER_ROLE_CHANGE).
 */
export async function POST(request: NextRequest) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;
  const { caller } = gate;

  // SEC-07: the body (userId, role) is validated before any role
  // change is considered — an unknown role or a non-UUID userId is
  // 400, and the 256 KiB cap applies.
  const parsedBody = await readValidatedJsonBody(request, userRoleSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;
  const userId = body.userId;
  const role = body.role as UserRole;
  if (userId === caller.id) {
    return NextResponse.json(
      { error: "You cannot change your own role" },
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

  const { data: target, error: targetError } = await admin
    .from("profiles")
    .select("id, email, role")
    .eq("id", userId)
    .single();
  if (targetError || !target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  const currentRole = (target as { role: UserRole }).role;

  const touchesElevated =
    role !== "user" || currentRole !== "user";
  if (touchesElevated && caller.role !== "super_admin") {
    return NextResponse.json(
      { error: "Only a super_admin can grant or remove admin / super_admin roles" },
      { status: 403 }
    );
  }
  if (currentRole === role) {
    return NextResponse.json({ user: target });
  }

  const { error: updateError } = await admin
    .from("profiles")
    .update({ role, updated_at: new Date().toISOString() })
    .eq("id", userId);
  if (updateError) {
    return NextResponse.json(
      { error: `Failed to change role: ${updateError.message}` },
      { status: 500 }
    );
  }

  await insertAuditLog(admin, {
    actorId: caller.id,
    action: "USER_ROLE_CHANGE",
    resource: `user:${userId}`,
    metadata: {
      email: (target as { email: string }).email,
      from: currentRole,
      to: role,
      actor_email: caller.email,
    },
  });

  return NextResponse.json({
    user: { ...(target as Record<string, unknown>), role },
  });
}
