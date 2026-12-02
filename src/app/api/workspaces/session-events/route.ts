import { NextRequest, NextResponse } from "next/server";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import { recordLoginEvent } from "@/lib/auth/workspace";
import { resolveServerWorkspaceId } from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { sessionEventSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

/**
 * POST /api/workspaces/session-events { event: "login" | "logout" }
 * (AUTH-02).
 *
 * Writes a `login_events` row for the caller's verified session.
 * Fired once per browser session by the dashboard layout (which every
 * sign-in lands on, password and OAuth alike). A `login` event for
 * the same user within the last 10 minutes is deduped server-side so
 * reloads and navigation do not flood the table.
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

  // SEC-07: `{event}` is validated before the row is written — an
  // event other than "login"/"logout" is 400 instead of being
  // silently coerced to "login" (the old fallback), and the 256 KiB
  // cap applies.
  const parsedBody = await readValidatedJsonBody(request, sessionEventSchema);
  if (!parsedBody.ok) return parsedBody.response;
  // The shim's z.enum widens to `string`; the schema already proved
  // this is "login" | "logout", so the narrowing is safe.
  const event = parsedBody.data.event as "login" | "logout";

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }

  // Dedupe: same user + event within 10 minutes → already recorded.
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: recent } = await admin
    .from("login_events")
    .select("id, created_at")
    .eq("user_id", user.id)
    .eq("event", event)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (recent && String((recent as { created_at: string }).created_at) >= since) {
    return NextResponse.json({ recorded: false, deduped: true });
  }

  const workspaceId = await resolveServerWorkspaceId(admin, user.id);
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded ? forwarded.split(",")[0].trim() : null;
  await recordLoginEvent(admin, {
    userId: user.id,
    workspaceId,
    event,
    ip,
    userAgent: request.headers.get("user-agent"),
  });
  return NextResponse.json({ recorded: true });
}
