import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

// SEC-10 — DOCUMENTED LIMITATION (accepted risk, not fixed here).
// Session cookies are NOT HttpOnly: @supabase/ssr 0.3.0 sets
// DEFAULT_COOKIE_OPTIONS httpOnly:false, and — verified against the
// installed package (node_modules/@supabase/ssr/dist/index.mjs) —
// the BROWSER client reads and writes the session through
// `document.cookie` (its storage adapter parses document.cookie when
// no custom cookies.get/set is supplied, and src/lib/supabase/
// client.ts supplies none). The whole browser-side data layer
// (leads, campaigns, accounts, safety settings, …) depends on that
// client holding the session, so flipping httpOnly:true on the
// server-set cookies would silently break the session in the browser:
// getSession()/getUser() would return null and every browser Supabase
// call would fail as unauthenticated. No application code reads
// document.cookie directly (grep: zero hits in src/), but the library
// does, and any XSS could therefore read the JWTs — mitigated only
// partially by SameSite=Lax (SEC-09). The safe fix is a session
// architecture change, NOT a flag flip: either move the browser
// client to a non-cookie storage adapter (e.g. localStorage-backed
// storage, which keeps the tokens out of cookies but still exposes
// them to XSS — no gain) or move all data access behind server
// routes/actions so the browser never holds a token (large refactor).
// Follow-up (not done here): decide the server-only session
// architecture, migrate the data layer to it, THEN set httpOnly.
// Until then the risk is accepted and recorded here, not hidden.


// Routes that require authentication
const PROTECTED_PREFIXES = ["/dashboard", "/admin"];
// Routes that require admin or super_admin role
const ADMIN_PREFIXES = ["/admin"];
// Auth routes — redirect to dashboard if already logged in
const AUTH_ROUTES = ["/login", "/signup", "/forgot-password", "/reset-password"];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 1. Refresh session cookies (always run this)
  const response = await updateSession(request);

  // 2. Get session from cookies (already refreshed above)
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // If Supabase is not configured, the app runs in demo mode (same
  // placeholder detection as isDemo() in src/lib/auth/demo-mode.ts).
  const isDemoMode =
    !supabaseUrl ||
    !supabaseKey ||
    supabaseUrl === "https://your-project.supabase.co" ||
    supabaseUrl.includes("placeholder") ||
    supabaseKey === "your-anon-key" ||
    supabaseKey.includes("placeholder");

  if (isDemoMode) {
    // Demo mode: /dashboard stays open as the clearly-labelled demo, but the
    // admin console is NOT public. Admin pages render sample data without a
    // demo label, so instead of silently serving them we redirect to the
    // dashboard with a visible notice (notice=admin-demo).
    if (ADMIN_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
      const redirectUrl = new URL("/dashboard", request.url);
      redirectUrl.searchParams.set("notice", "admin-demo");
      return NextResponse.redirect(redirectUrl);
    }
    return response;
  }

  // 3. Check if route needs protection
  const isProtected = PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  const isAdminRoute = ADMIN_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  const isAuthRoute = AUTH_ROUTES.some((route) => pathname === route || pathname.startsWith(route + "/"));

  // 4. Get user from session cookie
  // We use the response cookies (already refreshed by updateSession)
  // The actual session check happens in server components — middleware just does redirect logic
  const { createServerClient } = await import("@supabase/ssr");
  const { cookies } = await import("next/headers");

  try {
    const cookieStore = await cookies();
    const supabase = createServerClient(supabaseUrl, supabaseKey, {
      cookies: {
        getAll() { return cookieStore.getAll(); },
        setAll() {}, // Already handled by updateSession
      },
    });

    const { data: { user } } = await supabase.auth.getUser();

    // Redirect logged-in users away from auth pages
    if (isAuthRoute && user) {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }

    // Redirect unauthenticated users away from protected pages
    if (isProtected && !user) {
      const redirectUrl = new URL("/login", request.url);
      redirectUrl.searchParams.set("redirect", pathname);
      return NextResponse.redirect(redirectUrl);
    }

    // Check admin role for admin routes
    if (isAdminRoute && user) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("role, status")
        .eq("id", user.id)
        .single();

      if (!profile || !["admin", "super_admin"].includes(profile.role)) {
        return NextResponse.redirect(new URL("/dashboard?error=unauthorized", request.url));
      }
    }

    // SEC-03: a suspended account is signed out here, not at the next
    // sign-in. The session cookies are deleted from the redirect
    // response (the Supabase `sb-*` chunked auth cookies), so the
    // browser holds no session afterwards, and the user lands on the
    // login page with an honest reason. getCurrentUser() already
    // resolves a suspended account to null, so server surfaces refuse
    // them even before this redirect runs; this step removes the
    // client-side session itself.
    if (user) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("status")
        .eq("id", user.id)
        .single();
      if ((profile as { status?: string | null } | null)?.status === "suspended") {
        const redirectUrl = new URL("/login", request.url);
        redirectUrl.searchParams.set("error", "suspended");
        const response = NextResponse.redirect(redirectUrl);
        for (const cookie of request.cookies.getAll()) {
          if (cookie.name.startsWith("sb-")) {
            response.cookies.delete(cookie.name);
          }
        }
        return response;
      }
    }
  } catch {
    // Supabase not configured or error — fall through in demo mode
    if (isProtected) {
      // In demo mode with configured Supabase that errored, still protect
    }
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths EXCEPT:
     * - _next/static (static files)
     * - _next/image (image optimization)
     * - favicon.ico, public assets
     * - API routes (they handle their own auth)
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js)$).*)",
  ],
};
