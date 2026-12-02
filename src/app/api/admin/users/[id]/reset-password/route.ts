import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/server-auth";
import { createAdminClient } from "@/lib/supabase/server";
import { insertAuditLog } from "@/lib/server/workspace";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/users/[id]/reset-password (AUTH-02).
 *
 * Admin-initiated password-reset email: uses Supabase Auth's
 * reset-password email for the target's address, so the admin never
 * sees or sets the user's password. Delivery depends on the project's
 * Supabase SMTP configuration (owner-side); when Supabase cannot send
 * mail the call fails loudly instead of pretending it worked. Audited
 * (USER_PASSWORD_RESET_REQUESTED). The admin cannot reset their own
 * password this way — use the login page's "forgot password" flow.
 */
export async function POST(
  _request: Request,
  { params }: { params: { id: string } }
) {
  const gate = await requireAdminApi();
  if ("response" in gate) return gate.response;
  const { caller } = gate;

  if (params.id === caller.id) {
    return NextResponse.json(
      { error: "Use the login page's forgot-password flow for your own account" },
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

  const { data: target, error: targetError } = await admin
    .from("profiles")
    .select("id, email")
    .eq("id", params.id)
    .single();
  if (targetError || !target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  const email = (target as { email: string }).email;

  const { error } = await admin.auth.resetPasswordForEmail(email);
  if (error) {
    return NextResponse.json(
      { error: `Failed to send the reset email: ${error.message}` },
      { status: 502 }
    );
  }

  await insertAuditLog(admin, {
    actorId: caller.id,
    action: "USER_PASSWORD_RESET_REQUESTED",
    resource: `user:${params.id}`,
    metadata: { email, actor_email: caller.email },
  });
  return NextResponse.json({ sent: true, email });
}
