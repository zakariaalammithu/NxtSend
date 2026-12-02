import { createClient } from "@/lib/supabase/client";
import { getDataMode } from "./mode";

/** The single workspace that exists in demo mode (matches the mock data). */
export const DEMO_WORKSPACE_ID = "ws_demo_001";
/** The demo persona's user id (matches the mock data). */
export const DEMO_USER_ID = "usr_demo_001";

/**
 * Client-side preference for the workspace the user last switched to.
 * This is a PREFERENCE, not a source of truth: every read validates it
 * against the live membership list, and resolution falls back to the
 * deterministic earliest membership when the stored id is not (or no
 * longer) a membership. See src/lib/server/workspace.ts for the
 * documented resolution rule (RBAC-05).
 */
const ACTIVE_WORKSPACE_KEY = "nxtsend:active_workspace_id";

export function getStoredActiveWorkspaceId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(ACTIVE_WORKSPACE_KEY);
  } catch {
    return null;
  }
}

export function setStoredActiveWorkspaceId(id: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (id) window.localStorage.setItem(ACTIVE_WORKSPACE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_WORKSPACE_KEY);
  } catch {
    /* storage unavailable — resolution still works via earliest membership */
  }
}

export interface MyWorkspace {
  id: string;
  name: string;
  plan: string;
  owner_id: string;
  status?: string;
  role: "owner" | "admin" | "member";
  joined_at: string;
  created_at: string;
}

/**
 * The signed-in user's workspaces, earliest-created first.
 * Returns the single demo workspace in demo mode.
 */
export async function listMyWorkspaces(): Promise<MyWorkspace[]> {
  if (getDataMode() === "demo") {
    return [
      {
        id: DEMO_WORKSPACE_ID,
        name: "Demo Workspace",
        plan: "free",
        owner_id: DEMO_USER_ID,
        role: "owner",
        joined_at: new Date(0).toISOString(),
        created_at: new Date(0).toISOString(),
      },
    ];
  }

  const supabase = createClient();
  if (!supabase) return [];

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("workspace_members")
    .select("workspace_id, role, joined_at, workspaces(id, name, plan, owner_id, status, created_at)")
    .eq("user_id", user.id);
  if (error || !data) return [];

  const rows = (data as unknown as Array<{
    workspace_id: string;
    role: "owner" | "admin" | "member";
    joined_at: string;
    workspaces: {
      id: string;
      name: string;
      plan: string;
      owner_id: string;
      status?: string;
      created_at: string;
    } | null;
  }>)
    .filter((r) => r.workspaces)
    .map((r) => ({
      id: r.workspaces!.id,
      name: r.workspaces!.name,
      plan: r.workspaces!.plan,
      owner_id: r.workspaces!.owner_id,
      status: r.workspaces!.status,
      role: r.role,
      joined_at: r.joined_at,
      created_at: r.workspaces!.created_at,
    }))
    .sort((a, b) =>
      a.created_at === b.created_at
        ? a.id < b.id
          ? -1
          : 1
        : a.created_at < b.created_at
          ? -1
          : 1
    );
  return rows;
}

/**
 * Resolves the workspace the signed-in user is working in.
 *
 * - Demo mode: always the demo workspace.
 * - Supabase mode: the explicitly switched workspace when it is still
 *   a membership, otherwise the user's EARLIEST membership
 *   (ORDER BY workspaces.created_at), falling back to the earliest
 *   workspace they own. All repository queries are additionally
 *   scoped by this id and enforced server-side by RLS, so a wrong id
 *   can only ever produce empty results, never another tenant's data.
 *
 * Returns null in Supabase mode when there is no session or no workspace
 * yet (pages should render their empty state in that case).
 */
export async function resolveWorkspaceId(): Promise<string | null> {
  if (getDataMode() === "demo") {
    return DEMO_WORKSPACE_ID;
  }

  const memberships = await listMyWorkspaces();
  if (memberships.length > 0) {
    const stored = getStoredActiveWorkspaceId();
    if (stored && memberships.some((w) => w.id === stored)) return stored;
    return memberships[0].id;
  }

  // No membership rows (e.g. legacy workspace created before the
  // owner-membership trigger, or a race at signup): earliest owned.
  const supabase = createClient();
  if (!supabase) return null;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: owned } = await supabase
    .from("workspaces")
    .select("id")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return (owned?.id as string | undefined) ?? null;
}
