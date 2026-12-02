import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/server-auth";
import { createAdminClient } from "@/lib/supabase/server";
import { insertAuditLog } from "@/lib/server/workspace";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/admin/users/[id] (ADM-01).
 *
 * Service-role delete: removes the auth user (the profiles row
 * cascades, as do workspace memberships). Ownership handling — the
 * route BLOCKS deletion when the user owns any workspace (409 with
 * the workspace list) instead of silently transferring ownership:
 * inventing a new owner for someone else's workspace would be a
 * destructive guess. Transfer first (admin workspaces page), then
 * delete. Every delete is audited BEFORE the auth user goes away.
 * The last super_admin cannot be deleted.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: { id: string } }
) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;
  const { caller } = gate;

  if (params.id === caller.id) {
    return NextResponse.json(
      { error: "You cannot delete your own account" },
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
    .eq("id", params.id)
    .single();
  if (targetError || !target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  const targetRow = target as { id: string; email: string; role: string };

  if (targetRow.role === "super_admin") {
    if (caller.role !== "super_admin") {
      return NextResponse.json(
        { error: "Only a super_admin can delete a super_admin" },
        { status: 403 }
      );
    }
    const { data: supers } = await admin
      .from("profiles")
      .select("id")
      .eq("role", "super_admin");
    if ((supers ?? []).length <= 1) {
      return NextResponse.json(
        { error: "Cannot delete the last super_admin" },
        { status: 400 }
      );
    }
  }

  // Ownership block: transfer owned workspaces first.
  const { data: owned } = await admin
    .from("workspaces")
    .select("id, name")
    .eq("owner_id", params.id)
    .order("created_at", { ascending: true });
  if (owned && owned.length > 0) {
    return NextResponse.json(
      {
        error:
          "This user owns workspaces. Transfer ownership of each workspace first, then delete.",
        ownedWorkspaces: owned,
      },
      { status: 409 }
    );
  }

  await insertAuditLog(admin, {
    actorId: caller.id,
    action: "USER_DELETE",
    resource: `user:${params.id}`,
    metadata: { email: targetRow.email, role: targetRow.role, actor_email: caller.email },
  });

  const { error: deleteError } = await admin.auth.admin.deleteUser(params.id);
  if (deleteError) {
    return NextResponse.json(
      { error: `Failed to delete user: ${deleteError.message}` },
      { status: 500 }
    );
  }
  return NextResponse.json({ deleted: true });
}
