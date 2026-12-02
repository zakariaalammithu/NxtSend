import { NextRequest, NextResponse } from "next/server";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import {
  getWorkspaceMembership,
  createInviteToken,
  hashInviteToken,
  INVITE_TTL_MS,
  insertAuditLog,
} from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { workspaceInviteSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

function originOf(request: NextRequest): string {
  return (
    request.headers.get("origin") ??
    process.env.NEXT_PUBLIC_APP_URL ??
    "https://app.nxtsend.com"
  );
}

/**
 * POST /api/workspaces/invites { workspaceId, email, role } (RBAC-04).
 *
 * Owner/admin only. Creates a pending invite with a 7-day expiry and
 * a SHA-256 token hash (the raw token is never stored). Any older
 * pending invite for the same email is revoked first.
 *
 * Email delivery is NOT wired: NxtSend has no invite-mail sender, so
 * the response returns the accept link and the inviter shares it
 * (the settings UI shows a copyable link). The link itself is the
 * credential — it is shown to the inviter exactly once.
 */
export async function POST(request: NextRequest) {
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

  // SEC-07: `{workspaceId, email, role?}` is validated before the
  // invite is created (email format + role enum, 256 KiB cap). The
  // email is trimmed + lowercased here (the shim has no `.trim()`);
  // a missing role defaults to "member" here (no `.default()`).
  const parsedBody = await readValidatedJsonBody(request, workspaceInviteSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const workspaceId = parsedBody.data.workspaceId;
  const email = parsedBody.data.email.trim().toLowerCase();
  const role = parsedBody.data.role ?? "member";

  const member = await getWorkspaceMembership(admin, user.id, workspaceId);
  if (!member || (member.role !== "owner" && member.role !== "admin")) {
    return NextResponse.json(
      { error: "Only the workspace owner or an admin can invite teammates" },
      { status: 403 }
    );
  }

  // Already a member?
  const { data: existingProfile } = await admin
    .from("profiles")
    .select("id")
    .eq("email", email)
    .maybeSingle();
  if (existingProfile) {
    const already = await getWorkspaceMembership(
      admin,
      String((existingProfile as { id: string }).id),
      workspaceId
    );
    if (already) {
      return NextResponse.json(
        { error: "This person is already a member of the workspace" },
        { status: 409 }
      );
    }
  }

  // Revoke any older pending invite for this email first.
  await admin
    .from("workspace_invites")
    .update({ status: "revoked" })
    .eq("workspace_id", workspaceId)
    .eq("email", email)
    .eq("status", "pending");

  const token = createInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
  const { data: invite, error } = await admin
    .from("workspace_invites")
    .insert({
      workspace_id: workspaceId,
      email,
      role,
      token_hash: hashInviteToken(token),
      expires_at: expiresAt,
      invited_by: user.id,
      status: "pending",
    })
    .select("id, email, role, status, expires_at, created_at")
    .single();
  if (error || !invite) {
    return NextResponse.json(
      { error: `Failed to create invite: ${error?.message ?? "unknown error"}` },
      { status: 500 }
    );
  }

  await insertAuditLog(admin, {
    actorId: user.id,
    workspaceId,
    action: "WORKSPACE_INVITE_CREATE",
    resource: `workspace:${workspaceId}:invite:${String((invite as { id: string }).id)}`,
    metadata: { email, role, actor_email: user.email },
  });

  const acceptUrl = `${originOf(request)}/api/workspaces/invites/accept?token=${token}`;
  return NextResponse.json(
    { invite, acceptUrl, token },
    { status: 201 }
  );
}

/**
 * GET /api/workspaces/invites?workspaceId=… — pending invites for a
 * workspace (owner/admin only). Used by the Team tab.
 */
export async function GET(request: NextRequest) {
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
  const workspaceId = new URL(request.url).searchParams.get("workspaceId") ?? "";
  if (!workspaceId) {
    return NextResponse.json({ error: "workspaceId is required" }, { status: 400 });
  }
  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }
  const member = await getWorkspaceMembership(admin, user.id, workspaceId);
  if (!member || (member.role !== "owner" && member.role !== "admin")) {
    return NextResponse.json(
      { error: "Only the workspace owner or an admin can view invites" },
      { status: 403 }
    );
  }
  const { data } = await admin
    .from("workspace_invites")
    .select("id, email, role, status, expires_at, created_at")
    .eq("workspace_id", workspaceId)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  return NextResponse.json({ invites: data ?? [] });
}
