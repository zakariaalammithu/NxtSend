import { NextRequest, NextResponse } from "next/server";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import { getWorkspaceMembership } from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { workspaceSwitchSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

/**
 * POST /api/workspaces/switch { workspaceId } (RBAC-05).
 *
 * Validates server-side that the caller is a member of the requested
 * workspace and returns it. The switch itself is remembered
 * client-side (localStorage — see src/lib/data/workspace.ts); this
 * endpoint is the authorisation check, not a stored pointer, so a
 * revoked membership can never keep resolving to a workspace the
 * caller no longer belongs to.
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

  // SEC-07: `{workspaceId}` is validated before the membership
  // check (256 KiB cap).
  const parsedBody = await readValidatedJsonBody(request, workspaceSwitchSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const workspaceId = parsedBody.data.workspaceId;

  const admin = createAdminClient();
  const checker = admin ?? supabase;
  const member = await getWorkspaceMembership(checker, user.id, workspaceId);
  if (!member) {
    return NextResponse.json(
      { error: "You are not a member of this workspace" },
      { status: 403 }
    );
  }

  const { data: ws, error } = await checker
    .from("workspaces")
    .select("id, name, plan, owner_id, status, created_at")
    .eq("id", workspaceId)
    .single();
  if (error || !ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  return NextResponse.json({
    workspace: { ...(ws as Record<string, unknown>), role: member.role },
  });
}
