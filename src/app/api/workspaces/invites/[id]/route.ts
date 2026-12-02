import { NextResponse } from "next/server";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import { getWorkspaceMembership, insertAuditLog } from "@/lib/server/workspace";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/workspaces/invites/[id] — revoke a pending invite
 * (RBAC-04). Owner/admin of the workspace only. Revoked invites can
 * no longer be accepted (the accept endpoint rejects non-pending
 * rows); the row is kept for the audit trail.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: { id: string } }
) {
  const supabase = await createServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase is not configured (demo mode)." },
      { status: 503 }
    );
  }
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }

  const { data: invite } = await admin
    .from("workspace_invites")
    .select("id, workspace_id, email, status")
    .eq("id", params.id)
    .maybeSingle();
  if (!invite) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }
  const row = invite as { workspace_id: string; email: string; status: string };
  const member = await getWorkspaceMembership(admin, user.id, row.workspace_id);
  if (!member || (member.role !== "owner" && member.role !== "admin")) {
    return NextResponse.json(
      { error: "Only the workspace owner or an admin can revoke invites" },
      { status: 403 }
    );
  }
  if (row.status !== "pending") {
    return NextResponse.json(
      { error: `Invite is already ${row.status}` },
      { status: 409 }
    );
  }

  const { error } = await admin
    .from("workspace_invites")
    .update({ status: "revoked" })
    .eq("id", params.id);
  if (error) {
    return NextResponse.json({ error: `Failed to revoke invite: ${error.message}` }, { status: 500 });
  }
  await insertAuditLog(admin, {
    actorId: user.id,
    workspaceId: row.workspace_id,
    action: "WORKSPACE_INVITE_REVOKE",
    resource: `workspace:${row.workspace_id}:invite:${params.id}`,
    metadata: { email: row.email, actor_email: user.email },
  });
  return NextResponse.json({ revoked: true });
}
