/**
 * Synchronous auth helpers — plain module (NO "use server").
 *
 * These helpers are synchronous, so they CANNOT live in
 * src/lib/auth/helpers.ts: a "use server" file may only export async
 * functions, and Next.js rejects the build when a "use server" module
 * exports a sync function (that broke the production build when
 * refuseDemoMutationResponse/isDemo were added to helpers.ts).
 * Anything that needs one of these imports it from here instead;
 * helpers.ts itself imports isDemo() from here for getCurrentUser().
 */
import { NextResponse } from "next/server";

/**
 * Checks whether the application is running in unconfigured demo mode.
 *
 * @returns True if NEXT_PUBLIC_SUPABASE_URL is missing or equals placeholder.
 */
export function isDemo(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  return (
    !url ||
    !key ||
    url === "https://your-project.supabase.co" ||
    url.includes("placeholder") ||
    key === "your-anon-key" ||
    key.includes("placeholder")
  );
}

/**
 * Demo-mode mutation refusal (SEC-12). Admin APIs serve labelled
 * demo stores when Supabase is unconfigured, but a mutation with no
 * session behind it must never pretend to be an admin action — and
 * credential-bearing surfaces must never disclose in demo mode.
 * Route handlers call this after resolving the admin gate when the
 * handler mutates state: `if (gate.mode === "demo") return
 * refuseDemoMutationResponse();`. Read-only demo routes keep serving
 * their labelled demo data.
 */
export function refuseDemoMutationResponse(): NextResponse {
  return NextResponse.json(
    {
      error:
        "Refused in Demo Mode: admin mutations need a configured Supabase project and a signed-in admin. Demo data is read-only sample data.",
      code: "demo_mode_read_only",
    },
    { status: 503 }
  );
}

/**
 * The 403 response for a suspended account, shared by the API
 * surfaces that enforce suspension (REST, webhooks, billing).
 */
export function suspendedAccountResponse(): NextResponse {
  return NextResponse.json(
    { error: "Forbidden: this account is suspended." },
    { status: 403 }
  );
}
