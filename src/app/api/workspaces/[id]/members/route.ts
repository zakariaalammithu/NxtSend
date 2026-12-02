import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import {
  getWorkspaceMembership,
  listWorkspaceMembersWithProfiles,
  insertAuditLog,
  type WorkspaceRole,
} from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import {
  workspaceMemberRoleSchema,
  workspaceMemberRemoveSchema,
} from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

interface RouteParams {
  params: { id: string };
}

async function callerMembership(
  request: NextRequest,
  workspaceId: string
): Promise<
  | NextResponse
  | {
      user: { id: string; email?: string | null };
      admin: SupabaseClient;
      member: { role: WorkspaceRole; joined_at: string };
    }
> {
  const supabase = await createServerClient();
  if (!supabase)
    return NextResponse.json(
      { error: "Supabase is not configured (demo mode)." },
      { status: 503 }
    );
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const admin = createAdminClient();
  if (!admin)
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  const member = await getWorkspaceMembership(admin, user.id, workspaceId);
  if (!member)
    return NextResponse.json(
      { error: "You are not a member of this workspace" },
      { status: 403 }
    );
  return { user, admin, member };
}

/**
 * GET /api/workspaces/[id]/members — real member list from
 * workspace_members + profiles, plus pending invites (RBAC-04).
 */
export async function GET(_request: Request, { params }: RouteParams) {
  const supabase = await createServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase is not configured (demo mode)." },
      { status: 503 }
    );
  }
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }
  const member = await getWorkspaceMembership(admin, user.id, params.id);
  if (!member) {
    return NextResponse.json(
      { error: "You are not a member of this workspace" },
      { status: 403 }
    );
  }
  const members = await listWorkspaceMembersWithProfiles(admin, params.id);
  const { data: invites } = await admin
    .from("workspace_invites")
    .select("id, email, role, status, expires_at, created_at")
    .eq("workspace_id", params.id)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  return NextResponse.json({
    members,
    pendingInvites: invites ?? [],
    myRole: member.role,
  });
}

/**
 * POST /api/workspaces/[id]/members { userId, role } — owner-only
 * role change, admin ↔ member (RBAC-06). The owner role can only
 * move via POST /api/workspaces/[id]/transfer.
 */
export async function POST(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  const ctx = await callerMembership(request, params.id);
  if (ctx instanceof NextResponse) return ctx;
  const { user, admin, member } = ctx;
  if (member.role !== "owner") {
    return NextResponse.json(
      { error: "Only the workspace owner can change member roles" },
      { status: 403 }
    );
  }

  // SEC-07: `{userId, role}` is validated before the role change
  // (role is admin/member only — ownership moves via transfer).
  const parsedBody = await readValidatedJsonBody(request, workspaceMemberRoleSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const userId = parsedBody.data.userId;
  const role = parsedBody.data.role as WorkspaceRole;
  if (userId === user.id) {
    return NextResponse.json(
      { error: "You cannot change your own role — transfer ownership instead" },
      { status: 400 }
    );
  }

  const target = await getWorkspaceMembership(admin, userId, params.id);
  if (!target) {
    return NextResponse.json({ error: "User is not a member of this workspace" }, { status: 404 });
  }
  if (target.role === "owner") {
    return NextResponse.json(
      { error: "The owner role can only move via ownership transfer" },
      { status: 400 }
    );
  }
  if (target.role === role) {
    return NextResponse.json({ member: { user_id: userId, role } });
  }

  const { error } = await admin
    .from("workspace_members")
    .update({ role })
    .eq("workspace_id", params.id)
    .eq("user_id", userId);
  if (error) {
    return NextResponse.json({ error: `Failed to change role: ${error.message}` }, { status: 500 });
  }
  await insertAuditLog(admin, {
    actorId: user.id,
    workspaceId: params.id,
    action: "WORKSPACE_ROLE_CHANGE",
    resource: `workspace:${params.id}:member:${userId}`,
    metadata: { from: target.role, to: role, actor_email: user.email },
  });
  return NextResponse.json({ member: { user_id: userId, role } });
}

/**
 * DELETE /api/workspaces/[id]/members { userId } — owner-only removal
 * (RBAC-04). The owner cannot remove themselves; ownership must be
 * transferred first. Removal deletes the workspace_members row, which
 * revokes access immediately (RLS is membership-based).
 */
export async function DELETE(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  const ctx = await callerMembership(request, params.id);
  if (ctx instanceof NextResponse) return ctx;
  const { user, admin, member } = ctx;
  if (member.role !== "owner") {
    return NextResponse.json(
      { error: "Only the workspace owner can remove members" },
      { status: 403 }
    );
  }

  // SEC-07: `{userId}` is validated before the removal (an empty
  // body is 400, as before — now with the 256 KiB cap as well).
  const parsedBody = await readValidatedJsonBody(request, workspaceMemberRemoveSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const userId = parsedBody.data.userId;
  if (userId === user.id) {
    return NextResponse.json(
      { error: "The owner cannot remove themselves — transfer ownership first" },
      { status: 400 }
    );
  }

  const target = await getWorkspaceMembership(admin, userId, params.id);
  if (!target) {
    return NextResponse.json({ error: "User is not a member of this workspace" }, { status: 404 });
  }
  if (target.role === "owner") {
    return NextResponse.json(
      { error: "The owner cannot be removed — transfer ownership first" },
      { status: 400 }
    );
  }

  const { error } = await admin
    .from("workspace_members")
    .delete()
    .eq("workspace_id", params.id)
    .eq("user_id", userId);
  if (error) {
    return NextResponse.json({ error: `Failed to remove member: ${error.message}` }, { status: 500 });
  }
  await insertAuditLog(admin, {
    actorId: user.id,
    workspaceId: params.id,
    action: "WORKSPACE_MEMBER_REMOVE",
    resource: `workspace:${params.id}:member:${userId}`,
    metadata: { removed_role: target.role, actor_email: user.email },
  });
  return NextResponse.json({ removed: true });
}
