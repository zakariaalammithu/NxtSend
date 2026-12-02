import { NextRequest, NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { bootstrapSchema, readValidatedJsonBody } from "@/lib/validation";

export const dynamic = "force-dynamic";

/**
 * Constant-time secret comparison. Both values are hashed first so the
 * comparison never leaks the secret's length and timingSafeEqual always
 * receives equal-length buffers.
 */
function secretsMatch(provided: string, expected: string): boolean {
  const providedHash = createHash("sha256").update(provided).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedHash, expectedHash);
}

/**
 * Rate-limit client key (SEC-11) — same rule as clientKey in
 * src/lib/support/route-helpers.ts: `x-real-ip` when the edge sets
 * it, else the LAST x-forwarded-for hop. The first entry is
 * client-controlled and spoofable, so it must never be the key.
 */
function rateLimitKey(request: NextRequest): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((hop) => hop.trim())
      .filter(Boolean);
    const lastHop = hops[hops.length - 1];
    if (lastHop) return lastHop;
  }
  return "unknown";
}

/**
 * Simple in-memory rate limit for bootstrap attempts: at most
 * RATE_LIMIT_MAX attempts per source IP per window. This is per-process
 * memory (on serverless it resets with the instance and is not shared
 * across instances) — it raises the cost of online guessing; the real
 * protection remains removing ADMIN_BOOTSTRAP_SECRET after first use.
 */
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const bootstrapAttempts = new Map<string, { count: number; windowStart: number }>();

function isRateLimited(ip: string): boolean {
  const entry = bootstrapAttempts.get(ip);
  if (!entry) return false;
  if (Date.now() - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    bootstrapAttempts.delete(ip);
    return false;
  }
  return entry.count >= RATE_LIMIT_MAX;
}

function recordAttempt(ip: string): void {
  const now = Date.now();
  const entry = bootstrapAttempts.get(ip);
  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    bootstrapAttempts.set(ip, { count: 1, windowStart: now });
  } else {
    entry.count += 1;
  }
}

/**
 * Admin Bootstrap Endpoint
 *
 * Promotes an EXISTING signed-up account to the super_admin role.
 * Protected by ADMIN_BOOTSTRAP_SECRET env var — the secret is the
 * capability; the email in the request only SELECTS which existing
 * account to promote and grants nothing by itself (there is no
 * email-based shortcut anywhere in this route).
 * Should be called ONCE after initial deployment, then the secret should
 * be removed from environment variables.
 *
 * The owner's own admin account is mithusquare@gmail.com (the default
 * below, used when the body omits `email`) — the owner signs up with
 * that address first, then runs this once (SETUP.md §5).
 *
 * Usage:
 *   curl -X POST https://your-domain.com/api/admin/bootstrap \
 *     -H "Content-Type: application/json" \
 *     -d '{"secret": "your-bootstrap-secret", "email": "mithusquare@gmail.com"}'
 */
export async function POST(request: NextRequest) {
  try {
    // 0. Rate limit (counts every attempt, before any secret handling).
    // In-memory per-process Map: on multi-instance/serverless
    // deployments each instance enforces its own budget (SEC-11 —
    // no shared store exists in this deployment, so no cross-instance
    // guarantee is claimed; the real protection remains removing
    // ADMIN_BOOTSTRAP_SECRET after first use).
    const clientIp = rateLimitKey(request);
    if (isRateLimited(clientIp)) {
      return NextResponse.json(
        { error: "Too many bootstrap attempts. Try again later." },
        { status: 429 }
      );
    }
    recordAttempt(clientIp);

    // SEC-07: strict zod validation — unknown fields, non-email,
    // oversized secret → 400 before any secret handling.
    const parsed = await readValidatedJsonBody(request, bootstrapSchema);
    if (!parsed.ok) return parsed.response;
    const { secret, email } = parsed.data;

    // 1. Validate secret exists and matches
    const bootstrapSecret = process.env.ADMIN_BOOTSTRAP_SECRET;
    if (!bootstrapSecret || bootstrapSecret === "change-me-to-a-random-64-character-string-before-use") {
      return NextResponse.json(
        { error: "Bootstrap is not configured. Set ADMIN_BOOTSTRAP_SECRET in your environment." },
        { status: 403 }
      );
    }

    if (!secret || !secretsMatch(secret, bootstrapSecret)) {
      // Log the attempt without revealing details
      console.warn("[Bootstrap] Unauthorized bootstrap attempt from:", clientIp);
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // 2. Validate email. The default is the owner's signup address
    // (mithusquare@gmail.com); an explicit `email` in the body selects a
    // different EXISTING account. Either way the email only selects the
    // account — promotion requires the bootstrap secret above.
    const targetEmail = email || "mithusquare@gmail.com";

    // 3. Check Supabase is configured
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey ||
        supabaseUrl === "https://your-project.supabase.co" ||
        serviceRoleKey === "your-service-role-key-here") {
      return NextResponse.json(
        { error: "Supabase is not configured. Bootstrap cannot run in demo mode." },
        { status: 503 }
      );
    }

    // 4. Use service role to bypass RLS and set role
    // NOTE: createClient is imported dynamically to ensure this never runs client-side
    const { createClient } = await import("@supabase/supabase-js");
    const adminSupabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });

    // Check if user exists in auth, paging through listUsers so a
    // target beyond the first page is not wrongly reported missing.
    let authUser: { id: string; email?: string | null } | null = null;
    for (let page = 1; page <= 100 && !authUser; page++) {
      const { data: userList, error: userError } =
        await adminSupabase.auth.admin.listUsers({ page, perPage: 100 });
      if (userError) {
        return NextResponse.json({ error: "Failed to query users" }, { status: 500 });
      }
      const users = userList.users ?? [];
      authUser = users.find((u) => u.email === targetEmail) ?? null;
      if (users.length < 100) break;
    }
    if (!authUser) {
      return NextResponse.json(
        { error: `No user found with email ${targetEmail}. They must sign up first.` },
        { status: 404 }
      );
    }

    // One-time guard: bootstrap may only create the FIRST super_admin.
    // Once one exists, further promotions must go through the admin
    // UI by an existing super_admin — leaving the env secret in place
    // must not mint additional super_admins indefinitely.
    const { data: existingAdmins, error: existingAdminError } =
      await adminSupabase.from("profiles").select("id").eq("role", "super_admin");
    if (existingAdminError) {
      return NextResponse.json({ error: "Failed to check existing admins" }, { status: 500 });
    }
    const existingAdminIds = (existingAdmins ?? []).map((row) => row.id);
    if (existingAdminIds.includes(authUser.id)) {
      return NextResponse.json({
        success: true,
        message: `${targetEmail} is already a super_admin.`,
      });
    }
    if (existingAdminIds.length > 0) {
      return NextResponse.json(
        { error: "Bootstrap already used: a super_admin already exists. Promote further admins from the admin panel." },
        { status: 403 }
      );
    }

    // SEC-20: "bootstrap consumed" marker. The guard above passes
    // again if the only super_admin is deleted/demoted while the
    // secret is still set — that re-mints a super_admin. The marker
    // is the ADMIN_BOOTSTRAP audit row this route writes on every
    // successful promotion (step 6): it survives super_admin
    // deletion/demotion, so a second bootstrap is refused even when
    // no super_admin remains. The audit trail is append-only in
    // practice (service-role inserts only, migration 002), and the
    // marker is checked before any promotion, so deleting the marker
    // would require service-role DB access — at which point the
    // attacker already owns the project.
    const { data: priorBootstrap, error: priorBootstrapError } =
      await adminSupabase
        .from("audit_logs")
        .select("id")
        .eq("action", "ADMIN_BOOTSTRAP")
        .limit(1);
    if (priorBootstrapError) {
      return NextResponse.json({ error: "Failed to check bootstrap history" }, { status: 500 });
    }
    if (priorBootstrap && priorBootstrap.length > 0) {
      return NextResponse.json(
        { error: "Bootstrap already consumed: a super_admin was created with this secret before. Promote further admins from the admin panel." },
        { status: 403 }
      );
    }

    // 5. Update profile role
    const { error: updateError } = await adminSupabase
      .from("profiles")
      .update({ role: "super_admin", updated_at: new Date().toISOString() })
      .eq("id", authUser.id);

    if (updateError) {
      console.error("[Bootstrap] Update failed:", updateError);
      return NextResponse.json({ error: "Failed to update role" }, { status: 500 });
    }

    // 6. Log audit entry. The actor is the (unauthenticated) holder of
    // the bootstrap secret, NOT the promoted account — recording the
    // target as actor_id would make the audit trail misleading, so
    // actor_id is left null and the target is recorded in metadata.
    await adminSupabase.from("audit_logs").insert({
      actor_id: null,
      action: "ADMIN_BOOTSTRAP",
      resource: "profiles",
      metadata: {
        email: targetEmail,
        target_user_id: authUser.id,
        role_granted: "super_admin",
        timestamp: new Date().toISOString(),
      },
    });

    console.info(`[Bootstrap] Successfully promoted ${targetEmail} to super_admin.`);
    console.warn("[Bootstrap] IMPORTANT: Remove ADMIN_BOOTSTRAP_SECRET from your environment now!");

    return NextResponse.json({
      success: true,
      message: `Successfully promoted ${targetEmail} to super_admin.`,
      action_required: "Remove ADMIN_BOOTSTRAP_SECRET from your environment variables immediately to prevent re-use.",
    });
  } catch (error) {
    console.error("[Bootstrap] Unexpected error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// Block all other methods
export async function GET() {
  return NextResponse.json({ error: "Method not allowed" }, { status: 405 });
}
