import { NextResponse } from "next/server";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import { getStripeClient } from "@/lib/billing/stripe-client";
import {
  getWorkspaceMembership,
  deleteWorkspaceAndBilling,
  insertAuditLog,
} from "@/lib/server/workspace";

export const dynamic = "force-dynamic";

interface RouteParams {
  params: { id: string };
}

/** GET /api/workspaces/[id] — the workspace, for members only. */
export async function GET(_request: Request, { params }: RouteParams) {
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
  const checker = admin ?? supabase;
  const member = await getWorkspaceMembership(checker, user.id, params.id);
  if (!member) {
    return NextResponse.json(
      { error: "You are not a member of this workspace" },
      { status: 403 }
    );
  }
  const { data: ws, error } = await checker
    .from("workspaces")
    .select("id, name, plan, owner_id, status, created_at, updated_at")
    .eq("id", params.id)
    .single();
  if (error || !ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }
  return NextResponse.json({
    workspace: { ...(ws as Record<string, unknown>), role: member.role },
  });
}

/**
 * DELETE /api/workspaces/[id] — owner-only workspace delete (RBAC-05).
 *
 * The caller must be the workspace owner. Handling (see
 * deleteWorkspaceAndBilling): the Stripe subscription is cancelled
 * when one exists and Stripe is configured; the Stripe CUSTOMER is
 * NOT deleted; billing history (`billing_events`) and the audit trail
 * are retained, not deleted; tenant data cascades with the workspace
 * row. The delete is audited BEFORE the row goes away.
 */
export async function DELETE(_request: Request, { params }: RouteParams) {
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
  if (!member) {
    return NextResponse.json(
      { error: "You are not a member of this workspace" },
      { status: 403 }
    );
  }
  if (member.role !== "owner") {
    return NextResponse.json(
      { error: "Only the workspace owner can delete the workspace" },
      { status: 403 }
    );
  }

  const { data: ws } = await admin
    .from("workspaces")
    .select("id, name")
    .eq("id", params.id)
    .single();
  if (!ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  await insertAuditLog(admin, {
    actorId: user.id,
    workspaceId: params.id,
    action: "WORKSPACE_DELETE",
    resource: `workspace:${params.id}`,
    metadata: {
      name: (ws as { name: string }).name,
      actor_email: user.email,
    },
  });

  try {
    const result = await deleteWorkspaceAndBilling(
      admin,
      params.id,
      getStripeClient()
    );
    return NextResponse.json({ deleted: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete workspace" },
      { status: 500 }
    );
  }
}
