import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/server-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/workspaces (ADM-02).
 *
 * Every workspace with its owner, plan, member count and subscription.
 * Workspaces are ordered by created_at descending (newest first) for
 * the admin list. Served with the service role after requireAdminApi.
 */
export async function GET() {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }

  const { data: workspaces, error } = await admin
    .from("workspaces")
    .select("id, owner_id, name, plan, status, created_at, updated_at")
    .order("created_at", { ascending: false });
  if (error) {
    return NextResponse.json(
      { error: `Failed to load workspaces: ${error.message}` },
      { status: 500 }
    );
  }
  const rows = (workspaces ?? []) as Array<Record<string, unknown>>;
  const ids = rows.map((w) => String(w.id));
  const ownerIds = Array.from(new Set(rows.map((w) => String(w.owner_id))));

  const [{ data: members }, { data: subs }, { data: owners }] = await Promise.all([
    ids.length
      ? admin.from("workspace_members").select("workspace_id").in("workspace_id", ids)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
    ids.length
      ? admin.from("subscriptions").select("workspace_id, plan, status, stripe_subscription_id, current_period_end").in("workspace_id", ids)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
    ownerIds.length
      ? admin.from("profiles").select("id, email, full_name").in("id", ownerIds)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
  ]);

  const memberCount = new Map<string, number>();
  for (const m of (members ?? []) as Array<Record<string, unknown>>) {
    const k = String(m.workspace_id);
    memberCount.set(k, (memberCount.get(k) ?? 0) + 1);
  }
  const subByWs = new Map(
    ((subs ?? []) as Array<Record<string, unknown>>).map((s) => [String(s.workspace_id), s])
  );
  const ownerById = new Map(
    ((owners ?? []) as Array<Record<string, unknown>>).map((o) => [String(o.id), o])
  );

  return NextResponse.json({
    workspaces: rows.map((w) => ({
      ...w,
      owner: ownerById.get(String(w.owner_id)) ?? null,
      member_count: memberCount.get(String(w.id)) ?? 0,
      subscription: subByWs.get(String(w.id)) ?? null,
    })),
  });
}
