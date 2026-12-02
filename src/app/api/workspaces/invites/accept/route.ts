import { NextRequest, NextResponse } from "next/server";
import { createServerClient, createAdminClient } from "@/lib/supabase/server";
import { hashInviteToken, insertAuditLog } from "@/lib/server/workspace";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { inviteAcceptSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

/**
 * Invite accept (RBAC-04).
 *
 * POST /api/workspaces/invites/accept { token } — session + token →
 * workspace_members insert. The token must belong to a pending,
 * unexpired invite whose email matches the signed-in user's email
 * (an invite is addressed to one person; anyone else gets 403).
 * Accepting is idempotent: an already-member invitee gets the
 * workspace back and the invite is marked accepted.
 *
 * GET ?token=… renders a minimal confirmation page (plain HTML form,
 * no JS) because there is no dedicated invite-accept UI page yet:
 * the link the inviter shares points here, the invitee signs in if
 * needed, confirms, and lands on the dashboard. JSON clients should
 * POST the token directly.
 */

interface InviteRow {
  id: string;
  workspace_id: string;
  email: string;
  role: "admin" | "member";
  status: string;
  expires_at: string;
  accepted_at: string | null;
}

function acceptPage(token: string, message: string | null, ok: boolean): NextResponse {
  const safe = message ? message.replace(/</g, "&lt;") : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Join workspace — NxtSend</title></head><body style="font-family:system-ui,sans-serif;max-width:480px;margin:80px auto;padding:0 16px;color:#111"><h1>Join workspace</h1>${safe ? `<p>${safe}</p>` : ""}${ok ? "" : `<form method="post" action="/api/workspaces/invites/accept"><input type="hidden" name="token" value="${token.replace(/"/g, "&quot;")}"><p>You were invited to join a NxtSend workspace. Make sure you are signed in with the invited email address, then confirm.</p><button type="submit" style="background:#7c3aed;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer">Accept invitation</button></form><p><a href="/login">Sign in</a> first if you do not have a NxtSend account yet — use the invited email address, then open this link again.</p>`}</body></html>`;
  return new NextResponse(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export async function GET(request: NextRequest) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!token) return acceptPage("", "This invite link is missing its token.", false);
  return acceptPage(token, null, false);
}

export async function POST(request: NextRequest) {
  const contentType = request.headers.get("content-type") ?? "";
  let token = "";
  let wantsHtml = false;
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = await request.formData();
    token = String(form.get("token") ?? "");
    wantsHtml = true;
  } else {
    // SEC-07: the JSON branch's `{token}` is validated (256 KiB
    // cap); the form-data branch above is unchanged.
    const parsedBody = await readValidatedJsonBody(request, inviteAcceptSchema);
    if (!parsedBody.ok) return parsedBody.response;
    token = parsedBody.data.token;
  }
  if (!token) {
    return NextResponse.json({ error: "token is required" }, { status: 400 });
  }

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
    if (wantsHtml) {
      return acceptPage(token, "You need to sign in first — use the invited email address, then open the invite link again.", false);
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Service role is not configured on the server." },
      { status: 503 }
    );
  }

  const { data: invite, error } = await admin
    .from("workspace_invites")
    .select("id, workspace_id, email, role, status, expires_at, accepted_at")
    .eq("token_hash", hashInviteToken(token))
    .maybeSingle();
  const row = invite as InviteRow | null;
  if (error || !row) {
    const msg = "This invite link is invalid.";
    if (wantsHtml) return acceptPage(token, msg, false);
    return NextResponse.json({ error: msg }, { status: 404 });
  }
  if (row.status !== "pending") {
    const msg =
      row.status === "accepted"
        ? "This invite was already accepted."
        : "This invite is no longer valid.";
    if (wantsHtml) return acceptPage(token, msg, false);
    return NextResponse.json({ error: msg }, { status: 410 });
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await admin
      .from("workspace_invites")
      .update({ status: "expired" })
      .eq("id", row.id);
    const msg = "This invite has expired. Ask the workspace owner to send a new one.";
    if (wantsHtml) return acceptPage(token, msg, false);
    return NextResponse.json({ error: msg }, { status: 410 });
  }
  if (String(user.email ?? "").toLowerCase() !== row.email.toLowerCase()) {
    const msg = `This invite was sent to ${row.email}. Sign in with that email address to accept it.`;
    if (wantsHtml) return acceptPage(token, msg, false);
    return NextResponse.json({ error: msg }, { status: 403 });
  }

  // Idempotent membership insert (already a member → keep their role).
  const { data: existing } = await admin
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", row.workspace_id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!existing) {
    const { error: insertError } = await admin
      .from("workspace_members")
      .insert({ workspace_id: row.workspace_id, user_id: user.id, role: row.role });
    if (insertError) {
      const msg = `Failed to join the workspace: ${insertError.message}`;
      if (wantsHtml) return acceptPage(token, msg, false);
      return NextResponse.json({ error: msg }, { status: 500 });
    }
  }
  await admin
    .from("workspace_invites")
    .update({ status: "accepted", accepted_at: new Date().toISOString() })
    .eq("id", row.id);
  await insertAuditLog(admin, {
    actorId: user.id,
    workspaceId: row.workspace_id,
    action: "WORKSPACE_INVITE_ACCEPT",
    resource: `workspace:${row.workspace_id}:invite:${row.id}`,
    metadata: { email: row.email, role: row.role },
  });

  if (wantsHtml) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }
  return NextResponse.json({
    accepted: true,
    workspaceId: row.workspace_id,
    role: row.role,
  });
}
