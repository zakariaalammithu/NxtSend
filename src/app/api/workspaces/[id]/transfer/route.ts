import { NextRequest, NextResponse } from "next/server";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import { getWorkspaceMembership, insertAuditLog } from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { workspaceTransferSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

/**
 * POST /api/workspaces/[id]/transfer { newOwnerId } — explicit
 * ownership transfer with confirmation (RBAC-06, ADM-02).
 *
 * Only the current owner can transfer, and only to an existing member.
 * The old owner becomes `admin`, the new owner becomes `owner`, and
 * workspaces.owner_id moves — atomically as far as the two updates
 * go, with an audit entry. There is no "recovery" back-door: a
 * workspace whose owner leaves without transferring keeps its last
 * owner; a platform admin can transfer it via
 * PATCH /api/admin/workspaces/[id].
 */
export async function POST(
  request: NextRequest,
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

  const member = await getWorkspaceMembership(admin, user.id, params.id);
  if (!member || member.role !== "owner") {
    return NextResponse.json(
      { error: "Only the workspace owner can transfer ownership" },
      { status: 403 }
    );
  }

  // SEC-07: `{newOwnerId, confirm: true}` is validated before the
  // transfer — a missing newOwnerId or anything but confirm: true
  // is 400 (the explicit-confirmation rule is now enforced by the
  // schema, not only by the check below), and the 256 KiB cap
  // applies.
  const parsedBody = await readValidatedJsonBody(request, workspaceTransferSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const newOwnerId = parsedBody.data.newOwnerId;
  if (newOwnerId === user.id) {
    return NextResponse.json(
      { error: "You already own this workspace" },
      { status: 400 }
    );
  }

  const target = await getWorkspaceMembership(admin, newOwnerId, params.id);
  if (!target) {
    return NextResponse.json(
      { error: "The new owner must already be a member of this workspace" },
      { status: 404 }
    );
  }

  const { error: wsError } = await admin
    .from("workspaces")
    .update({ owner_id: newOwnerId })
    .eq("id", params.id);
  if (wsError) {
    return NextResponse.json(
      { error: `Failed to transfer ownership: ${wsError.message}` },
      { status: 500 }
    );
  }
  await admin
    .from("workspace_members")
    .update({ role: "admin" })
    .eq("workspace_id", params.id)
    .eq("user_id", user.id);
  await admin
    .from("workspace_members")
    .update({ role: "owner" })
    .eq("workspace_id", params.id)
    .eq("user_id", newOwnerId);

  await insertAuditLog(admin, {
    actorId: user.id,
    workspaceId: params.id,
    action: "WORKSPACE_TRANSFER",
    resource: `workspace:${params.id}`,
    metadata: {
      from: user.id,
      to: newOwnerId,
      actor_email: user.email,
    },
  });
  return NextResponse.json({ transferred: true, newOwnerId });
}
