"use server";

import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@/lib/supabase/server";
import { isDemo } from "./demo-mode";
import type { Profile, UserRole } from "@/types";

/**
 * Shared suspension check (SEC-03/SEC-04) — the single helper every
 * auth surface uses to decide whether an account is suspended.
 *
 * Reads `profiles.status` for the user through the caller's client:
 * a session client can read its own row under RLS; a service-role
 * client can read any row. Returns false when the row cannot be
 * read (fail-open on the read itself — the caller's own gate decides
 * what an unreadable profile means; getCurrentUser treats a missing
 * row as least-privilege, requireAdminApi refuses it outright).
 * Never throws.
 */
export async function isUserSuspended(
  client: SupabaseClient,
  userId: string
): Promise<boolean> {
  try {
    const { data } = await client
      .from("profiles")
      .select("status")
      .eq("id", userId)
      .maybeSingle();
    return (data as { status?: string | null } | null)?.status === "suspended";
  } catch {
    return false;
  }
}

/**
 * Fallback profile used when running in demo mode without Supabase connection.
 *
 * SECURITY: the demo profile is a plain "user", never an admin. The admin
 * console is additionally gated in middleware while in demo mode.
 */
const DEMO_USER_PROFILE: Profile = {
  id: "demo-user-001",
  email: "alex@nxtsend.com",
  full_name: "Alex Vance",
  avatar_url: null,
  role: "user",
  created_at: "2024-01-01T00:00:00.000Z",
};

/**
 * Retrieves the currently authenticated user's profile from the server session.
 * In demo mode, returns a mock active profile.
 *
 * SEC-03: a suspended account resolves to NO user here — every
 * server surface built on getCurrentUser()/requireAuth()/requireRole()
 * (pages, server actions, API helpers) refuses a suspended account
 * immediately, instead of waiting for the next sign-in. The session
 * JWT itself stays cryptographically valid until expiry; the hard
 * revocation is the admin signOut call in the status route plus the
 * RESTRICTIVE RLS guard (migration 039), which blocks direct
 * PostgREST access with a still-valid token.
 *
 * @returns Promise resolving to Profile or null if unauthenticated.
 */
export async function getCurrentUser(): Promise<Profile | null> {
  if (isDemo()) {
    return DEMO_USER_PROFILE;
  }

  const supabase = await createServerClient();
  if (!supabase) {
    return null;
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return null;
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, email, full_name, avatar_url, role, status, created_at")
    .eq("id", user.id)
    .single();

  if (profileError || !profile) {
    // SECURITY: role comes ONLY from the profiles row. Never fall back to
    // the auth user's metadata — it is writable by the user themselves via
    // the client SDK, so trusting it here was a privilege-escalation path
    // (SAAS_AUDIT F3). The profile row is auto-created by the
    // handle_new_user() trigger, so a missing row is an edge case:
    // default to least privilege.
    return {
      id: user.id,
      email: user.email ?? "",
      full_name: null,
      avatar_url: null,
      role: "user",
      created_at: user.created_at,
    };
  }

  // SEC-03: suspension takes effect here, not at the next sign-in.
  if ((profile as { status?: string | null }).status === "suspended") {
    return null;
  }

  return profile as Profile;
}

/**
 * Enforces that the current request has an authenticated session.
 * Throws a Next.js redirect to '/login' if not authenticated.
 *
 * @returns Promise resolving to the authenticated Profile.
 */
export async function requireAuth(): Promise<Profile> {
  const user = await getCurrentUser();

  if (!user) {
    redirect("/login");
  }

  return user;
}

/**
 * Enforces that the authenticated user possesses one of the allowed roles.
 * Redirects to '/' if the user lacks the required permission.
 *
 * @param role - Required UserRole or list of accepted UserRole values.
 * @returns Promise resolving to the authorized Profile.
 */
export async function requireRole(
  role: UserRole | UserRole[]
): Promise<Profile> {
  const user = await requireAuth();
  const allowedRoles = Array.isArray(role) ? role : [role];

  if (!allowedRoles.includes(user.role)) {
    redirect("/");
  }

  return user;
}
