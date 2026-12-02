import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/server-auth";
import { createAdminClient } from "@/lib/supabase/server";
import { getStripeClient } from "@/lib/billing/stripe-client";
import {
  getWorkspaceMembership,
  listWorkspaceMembersWithProfiles,
  deleteWorkspaceAndBilling,
  insertAuditLog,
} from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { workspaceActionSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

interface RouteParams {
  params: { id: string };
}

/**
 * GET /api/admin/workspaces/[id] (ADM-02) — workspace detail: owner,
 * members (with profiles), subscription, recent audit entries.
 */
export async function GET(_request: Request, { params }: RouteParams) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }
  const { data: ws, error } = await admin
    .from("workspaces")
    .select("id, owner_id, name, plan, status, created_at, updated_at")
    .eq("id", params.id)
    .single();
  if (error || !ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }
  const row = ws as Record<string, unknown>;
  const [{ data: owner }, { data: sub }, { data: audit }] = await Promise.all([
    admin.from("profiles").select("id, email, full_name").eq("id", String(row.owner_id)).maybeSingle(),
    admin.from("subscriptions").select("workspace_id, plan, status, stripe_subscription_id, stripe_customer_id, stripe_price_id, current_period_end").eq("workspace_id", params.id).maybeSingle(),
    admin.from("audit_logs").select("id, actor_id, action, resource, metadata, created_at").eq("workspace_id", params.id).order("created_at", { ascending: false }).limit(50),
  ]);
  const members = await listWorkspaceMembersWithProfiles(admin, params.id);
  return NextResponse.json({
    workspace: row,
    owner: owner ?? null,
    members,
    subscription: sub ?? null,
    audit: audit ?? [],
  });
}

/**
 * PATCH /api/admin/workspaces/[id] { action: "suspend" | "unsuspend"
 * | "transfer", newOwnerId? } (ADM-02).
 *
 * Suspend sets workspaces.status = 'suspended' (migration 040).
 * Write-blocking IS enforced for the shared context's write paths:
 * resolveCenterContext({ forWrite: true }) refuses a suspended
 * workspace with 403, and the write handlers that resolve through it
 * (email suppressions, verify, API keys, OAuth connect/callback,
 * disconnect, Muse authorize, email-auth check) pass forWrite. The
 * requireWritableWorkspace() helper in src/lib/server/workspace.ts is
 * the same gate for any other write route. Suspended workspaces are
 * still readable. Full coverage (every write route, RLS-level) is a
 * follow-up — routes that resolve through other contexts do not yet
 * check the flag.
 *
 * Transfer moves ownership to an existing member (old owner becomes
 * admin). Every action is audited.
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;
  const { caller } = gate;

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }

  // SEC-07: `{action, newOwnerId?}` is validated before the
  // workspace is touched — an unknown action or a non-UUID
  // newOwnerId is 400, and the 256 KiB cap applies.
  const parsedBody = await readValidatedJsonBody(request, workspaceActionSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;
  const action = body.action;

  const { data: ws } = await admin
    .from("workspaces")
    .select("id, name, owner_id, status")
    .eq("id", params.id)
    .single();
  if (!ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }
  const wsRow = ws as { id: string; name: string; owner_id: string; status: string };

  if (action === "suspend" || action === "unsuspend") {
    const status = action === "suspend" ? "suspended" : "active";
    const { error } = await admin
      .from("workspaces")
      .update({ status })
      .eq("id", params.id);
    if (error) {
      return NextResponse.json({ error: `Failed to ${action}: ${error.message}` }, { status: 500 });
    }
    await insertAuditLog(admin, {
      actorId: caller.id,
      workspaceId: params.id,
      action: action === "suspend" ? "WORKSPACE_SUSPEND" : "WORKSPACE_UNSUSPEND",
      resource: `workspace:${params.id}`,
      metadata: { name: wsRow.name, actor_email: caller.email },
    });
    return NextResponse.json({ workspace: { ...wsRow, status } });
  }

  if (action === "transfer") {
    const newOwnerId = typeof body.newOwnerId === "string" ? body.newOwnerId : "";
    if (!newOwnerId) {
      return NextResponse.json({ error: "newOwnerId is required" }, { status: 400 });
    }
    if (newOwnerId === wsRow.owner_id) {
      return NextResponse.json({ error: "That user already owns this workspace" }, { status: 400 });
    }
    const target = await getWorkspaceMembership(admin, newOwnerId, params.id);
    if (!target) {
      return NextResponse.json(
        { error: "The new owner must already be a member of this workspace" },
        { status: 404 }
      );
    }
    await admin.from("workspaces").update({ owner_id: newOwnerId }).eq("id", params.id);
    await admin.from("workspace_members").update({ role: "admin" }).eq("workspace_id", params.id).eq("user_id", wsRow.owner_id);
    await admin.from("workspace_members").update({ role: "owner" }).eq("workspace_id", params.id).eq("user_id", newOwnerId);
    await insertAuditLog(admin, {
      actorId: caller.id,
      workspaceId: params.id,
      action: "WORKSPACE_TRANSFER",
      resource: `workspace:${params.id}`,
      metadata: { from: wsRow.owner_id, to: newOwnerId, by_admin: caller.email },
    });
    return NextResponse.json({ transferred: true, newOwnerId });
  }

  return NextResponse.json(
    { error: 'action must be "suspend", "unsuspend" or "transfer"' },
    { status: 400 }
  );
}

/**
 * DELETE /api/admin/workspaces/[id] (ADM-02) — admin workspace delete.
 * Same handling as the owner delete: Stripe subscription cancelled,
 * Stripe customer kept, billing history and audit trail retained,
 * tenant data cascades. Audited before the row goes away.
 */
export async function DELETE(_request: Request, { params }: RouteParams) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;
  const { caller } = gate;

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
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
    actorId: caller.id,
    workspaceId: params.id,
    action: "WORKSPACE_DELETE",
    resource: `workspace:${params.id}`,
    metadata: { name: (ws as { name: string }).name, by_admin: caller.email },
  });
  try {
    const result = await deleteWorkspaceAndBilling(admin, params.id, getStripeClient());
    return NextResponse.json({ deleted: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete workspace" },
      { status: 500 }
    );
  }
}
