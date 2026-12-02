import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/server-auth";
import { createAdminClient } from "@/lib/supabase/server";
import { recordLoginEvent } from "@/lib/auth/workspace";
import { insertAuditLog } from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { sessionRevokeSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

/**
 * Admin Sessions view (AUTH-02 + ADM-06).
 *
 * GET /api/admin/sessions
 *   — default: recent login_events (latest 100), with the user's
 *     email resolved from profiles.
 *   — ?userId=… : per-user activity timeline (ADM-06): login_events
 *     for the user UNION audit_logs where they are the actor, merged
 *     newest-first. Workspace actions the user took appear via the
 *     audit rows; sign-ins via the login rows.
 *   — ?view=errors : persisted error_events (ADM-06 error-log
 *     viewer), newest first, latest 100.
 *
 * POST /api/admin/sessions { userId } — per-user session revocation
 * via auth.admin.signOut(userId): all of the user's sessions are
 * signed out server-side, a `session_revoked` login event is written
 * and the revocation is audited. The user is unauthenticated on
 * their next request.
 */
export async function GET(request: NextRequest) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }

  const params = new URL(request.url).searchParams;
  const view = params.get("view");
  const userId = params.get("userId") ?? "";

  if (view === "errors") {
    const { data, error } = await admin
      .from("error_events")
      .select("id, user_id, workspace_id, source, message, details, created_at")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) {
      return NextResponse.json({ error: `Failed to load error log: ${error.message}` }, { status: 500 });
    }
    return NextResponse.json({ errors: data ?? [] });
  }

  if (userId) {
    const [{ data: logins }, { data: audit }, { data: profile }] = await Promise.all([
      admin.from("login_events").select("id, user_id, workspace_id, event, ip, user_agent, created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(100),
      admin.from("audit_logs").select("id, actor_id, workspace_id, action, resource, metadata, created_at").eq("actor_id", userId).order("created_at", { ascending: false }).limit(100),
      admin.from("profiles").select("id, email, full_name").eq("id", userId).maybeSingle(),
    ]);
    const timeline = [
      ...((logins ?? []) as Array<Record<string, unknown>>).map((e) => ({
        kind: "login_event" as const,
        id: String(e.id),
        at: String(e.created_at),
        label: `Sign-in event: ${String(e.event)}`,
        detail: [e.ip ? `IP ${String(e.ip)}` : null, e.user_agent ? String(e.user_agent) : null].filter(Boolean).join(" · "),
        workspace_id: (e.workspace_id as string | null) ?? null,
      })),
      ...((audit ?? []) as Array<Record<string, unknown>>).map((a) => ({
        kind: "audit" as const,
        id: String(a.id),
        at: String(a.created_at),
        label: String(a.action),
        detail: String(a.resource ?? ""),
        workspace_id: (a.workspace_id as string | null) ?? null,
      })),
    ].sort((a, b) => (a.at < b.at ? 1 : -1));
    return NextResponse.json({ user: profile ?? null, timeline });
  }

  const { data: events, error } = await admin
    .from("login_events")
    .select("id, user_id, workspace_id, event, ip, user_agent, created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    return NextResponse.json({ error: `Failed to load sessions: ${error.message}` }, { status: 500 });
  }
  const userIds = Array.from(
    new Set(((events ?? []) as Array<Record<string, unknown>>).map((e) => String(e.user_id)))
  );
  const { data: profiles } = userIds.length
    ? await admin.from("profiles").select("id, email, full_name").in("id", userIds)
    : { data: [] as Array<Record<string, unknown>> };
  const byId = new Map(
    ((profiles ?? []) as Array<Record<string, unknown>>).map((p) => [String(p.id), p])
  );
  return NextResponse.json({
    events: ((events ?? []) as Array<Record<string, unknown>>).map((e) => ({
      ...e,
      user: byId.get(String(e.user_id)) ?? null,
    })),
  });
}

export async function POST(request: NextRequest) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;
  const { caller } = gate;

  // SEC-07: `{userId}` is validated before the revocation — a
  // missing or non-UUID userId is 400, and the 256 KiB cap applies.
  const parsedBody = await readValidatedJsonBody(request, sessionRevokeSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;
  const userId = body.userId;
  if (userId === caller.id) {
    return NextResponse.json(
      { error: "You cannot revoke your own sessions — sign out instead" },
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

  const { data: target } = await admin
    .from("profiles")
    .select("id, email")
    .eq("id", userId)
    .maybeSingle();
  if (!target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const { error } = await admin.auth.admin.signOut(userId);
  if (error) {
    return NextResponse.json(
      { error: `Failed to revoke sessions: ${error.message}` },
      { status: 502 }
    );
  }

  await recordLoginEvent(admin, {
    userId,
    event: "session_revoked",
  });
  await insertAuditLog(admin, {
    actorId: caller.id,
    action: "ADMIN_SESSION_REVOKE",
    resource: `user:${userId}`,
    metadata: { email: (target as { email: string }).email, actor_email: caller.email },
  });
  return NextResponse.json({ revoked: true });
}
