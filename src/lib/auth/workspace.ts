import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Ensures the given user owns a workspace, creating a default one if not.
 *
 * Why this exists: at signup time a workspace insert can legitimately fail or
 * be impossible — most importantly when the Supabase project requires email
 * confirmation, because signUp() then returns a user with NO session, and the
 * anon client cannot satisfy the workspaces RLS insert policy
 * (owner_id = auth.uid()). The previous code ignored the insert error and
 * navigated to /dashboard anyway, leaving confirmed users workspaceless.
 *
 * Strategy: attempt the insert at signup ONLY when a session exists, and
 * re-run this check on the first authenticated sign-in (LoginForm), where a
 * session is guaranteed. Errors are logged, never thrown — a missing
 * workspace must not lock a user out of signing in; the next sign-in retries.
 *
 * @param supabase - Authenticated browser Supabase client.
 * @param userId - The authenticated user's id (becomes workspaces.owner_id).
 * @param fullName - Optional display name used for the "<Name>'s Workspace"
 *   label only. Never used for any authorization decision.
 */
export async function ensureDefaultWorkspace(
  supabase: SupabaseClient,
  userId: string,
  fullName?: string | null
): Promise<void> {
  const { data: existing, error: selectError } = await supabase
    .from("workspaces")
    .select("id")
    .eq("owner_id", userId)
    .limit(1);

  if (selectError) {
    console.error(
      "[NxtSend] Could not check for an existing workspace:",
      selectError.message
    );
    return;
  }

  if (existing && existing.length > 0) {
    return;
  }

  const workspaceName = fullName ? `${fullName}'s Workspace` : "My Workspace";

  const { error: insertError } = await supabase.from("workspaces").insert({
    name: workspaceName,
    owner_id: userId,
    plan: "free",
  });

  if (insertError) {
    console.error(
      "[NxtSend] Failed to create default workspace:",
      insertError.message
    );
  }
}

/**
 * Records a login event (AUTH-02, migration 040 `login_events`).
 *
 * MUST be called with a service-role client from a route handler that
 * has already verified the caller's session — `login_events` has no
 * client RLS policies, so the browser must never write it directly.
 * Best-effort: a failed write is logged, never thrown — recording a
 * sign-in must not break the sign-in itself.
 *
 * NOTE on the call site: the canonical hooks are the password
 * login form (LoginForm POSTs to /api/workspaces/session-events
 * after a successful sign-in) and the OAuth callback
 * (/auth/callback calls this directly with the service-role client).
 * The dashboard layout also fires POST /api/workspaces/session-events
 * once per browser session, with a 10-minute server-side dedupe, so
 * one sign-in produces one `login` row even when both hooks fire.
 */
export async function recordLoginEvent(
  admin: SupabaseClient,
  entry: {
    userId: string;
    workspaceId?: string | null;
    event: "login" | "logout" | "session_revoked" | "password_reset_requested";
    ip?: string | null;
    userAgent?: string | null;
  }
): Promise<void> {
  try {
    const { error } = await admin.from("login_events").insert({
      user_id: entry.userId,
      workspace_id: entry.workspaceId ?? null,
      event: entry.event,
      ip: entry.ip ?? null,
      user_agent: entry.userAgent ?? null,
    });
    if (error) {
      console.error("[NxtSend] Failed to record login event:", error.message);
    }
  } catch (err) {
    console.error("[NxtSend] Failed to record login event:", err);
  }
}
