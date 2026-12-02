import { NextRequest, NextResponse } from "next/server";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import {
  listServerMemberships,
  insertAuditLog,
} from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { workspaceCreateSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

/**
 * GET /api/workspaces — the signed-in user's workspaces, earliest
 * first (deterministic resolution order, RBAC-05).
 */
export async function GET() {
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

  const memberships = await listServerMemberships(supabase, user.id);
  return NextResponse.json({
    workspaces: memberships.map((m) => ({
      id: m.workspaces?.id ?? m.workspace_id,
      name: m.workspaces?.name ?? "Workspace",
      plan: m.workspaces?.plan ?? "free",
      owner_id: m.workspaces?.owner_id ?? "",
      status: m.workspaces?.status ?? "active",
      role: m.role,
      joined_at: m.joined_at,
      created_at: m.workspaces?.created_at ?? m.joined_at,
    })),
  });
}

/**
 * POST /api/workspaces { name } — creates a workspace owned by the
 * caller (RBAC-05). The migration-001 trigger adds the owner as an
 * `owner` member row, so the new workspace appears in the membership
 * list immediately. Name is 1–80 chars.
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

  // SEC-07: `{name}` is validated before the insert (max 80 chars,
  // 256 KiB cap).
  const parsedBody = await readValidatedJsonBody(request, workspaceCreateSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const name = parsedBody.data.name;

  const { data, error } = await supabase
    .from("workspaces")
    .insert({ name, owner_id: user.id, plan: "free" })
    .select("id, name, plan, owner_id, created_at")
    .single();
  if (error || !data) {
    return NextResponse.json(
      { error: `Failed to create workspace: ${error?.message ?? "unknown error"}` },
      { status: 500 }
    );
  }

  const admin = createAdminClient();
  if (admin) {
    await insertAuditLog(admin, {
      actorId: user.id,
      workspaceId: String((data as { id: string }).id),
      action: "WORKSPACE_CREATE",
      resource: `workspace:${String((data as { id: string }).id)}`,
      metadata: { name, actor_email: user.email },
    });
  }

  return NextResponse.json(
    {
      workspace: {
        ...(data as Record<string, unknown>),
        role: "owner",
        status: "active",
      },
    },
    { status: 201 }
  );
}
