/**
 * Server-side workspace helpers for route handlers.
 *
 * Workspace resolution (RBAC-05 — deterministic, documented choice):
 * the active workspace is the caller's EARLIEST-created membership
 * (ORDER BY workspaces.created_at ascending). There is deliberately no
 * `active_workspace_id` column on profiles: a stored pointer can go
 * stale (workspace deleted / membership revoked) and would need a
 * second source of truth, while ORDER BY created_at is always
 * consistent with the membership rows themselves. An explicit switch
 * is remembered client-side (localStorage, see
 * src/lib/data/workspace.ts) and validated server-side by the switch
 * endpoint — it is a preference, not a second source of truth.
 */

import { randomBytes, createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

export type WorkspaceRole = "owner" | "admin" | "member";

export interface WorkspaceMembershipRow {
  workspace_id: string;
  role: WorkspaceRole;
  joined_at: string;
  workspaces?: {
    id: string;
    name: string;
    plan: string;
    owner_id: string;
    status?: string;
    created_at: string;
  } | null;
}

/** Earliest membership first — the deterministic resolution order. */
export function sortMembershipsEarliestFirst<T extends WorkspaceMembershipRow>(
  rows: T[]
): T[] {
  return [...rows].sort((a, b) => {
    const ca = a.workspaces?.created_at ?? a.joined_at ?? "";
    const cb = b.workspaces?.created_at ?? b.joined_at ?? "";
    if (ca === cb) return a.workspace_id < b.workspace_id ? -1 : 1;
    return ca < cb ? -1 : 1;
  });
}

/**
 * All memberships of a user with their workspace rows, earliest
 * workspace first. Uses the caller's SESSION client (RLS applies) or a
 * service-role client when the caller passes one.
 */
export async function listServerMemberships(
  supabase: SupabaseClient,
  userId: string
): Promise<WorkspaceMembershipRow[]> {
  const { data, error } = await supabase
    .from("workspace_members")
    .select("workspace_id, role, joined_at, workspaces(id, name, plan, owner_id, status, created_at)")
    .eq("user_id", userId);
  if (error || !data) return [];
  return sortMembershipsEarliestFirst(data as unknown as WorkspaceMembershipRow[]);
}

export async function resolveServerWorkspaceId(
  supabase: SupabaseClient,
  userId: string
): Promise<string | null> {
  const memberships = await listServerMemberships(supabase, userId);
  if (memberships.length > 0) return memberships[0].workspace_id;

  const { data: owned } = await supabase
    .from("workspaces")
    .select("id, created_at")
    .eq("owner_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return (owned?.id as string | undefined) ?? null;
}

/** The caller's role in a workspace, or null when not a member. */
export async function getWorkspaceMembership(
  supabase: SupabaseClient,
  userId: string,
  workspaceId: string
): Promise<{ role: WorkspaceRole; joined_at: string } | null> {
  const { data, error } = await supabase
    .from("workspace_members")
    .select("role, joined_at")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return data as { role: WorkspaceRole; joined_at: string };
}

/** True when the caller holds one of the given roles in the workspace. */
export async function hasWorkspaceRole(
  supabase: SupabaseClient,
  userId: string,
  workspaceId: string,
  roles: WorkspaceRole[]
): Promise<boolean> {
  const member = await getWorkspaceMembership(supabase, userId, workspaceId);
  return !!member && roles.includes(member.role);
}

// ── Suspended-workspace write-blocking (ADM-02) ────────────────────────────
// A suspended workspace stays READABLE, but no write may land in it.
// The check reads workspaces.status (migration 040) through the
// caller's client — service-role in resolveCenterContext's forWrite
// path, so a suspended flag set by an admin is visible immediately.
// Fail-open on a read error (logged), matching isUserSuspended: a
// transient read failure must not wedge every write, and the admin
// suspend/unsuspend routes themselves never call this.

/** True when the workspace's status is 'suspended'. Never throws. */
export async function isWorkspaceSuspended(
  client: SupabaseClient,
  workspaceId: string
): Promise<boolean> {
  try {
    const { data, error } = await client
      .from("workspaces")
      .select("status")
      .eq("id", workspaceId)
      .maybeSingle();
    if (error) {
      console.error("[NxtSend] Workspace suspension check failed:", error.message);
      return false;
    }
    return (data as { status?: string | null } | null)?.status === "suspended";
  } catch (err) {
    console.error("[NxtSend] Workspace suspension check failed:", err);
    return false;
  }
}

/**
 * The 403 response for a write attempted in a suspended workspace.
 * Route handlers use it as: `const blocked =
 * await requireWritableWorkspace(admin, workspaceId); if (blocked)
 * return blocked;`
 */
export async function requireWritableWorkspace(
  client: SupabaseClient,
  workspaceId: string
): Promise<NextResponse | null> {
  if (await isWorkspaceSuspended(client, workspaceId)) {
    return NextResponse.json(
      {
        error:
          "This workspace is suspended. Writes are blocked until an admin unsuspends it.",
        code: "workspace_suspended",
      },
      { status: 403 }
    );
  }
  return null;
}

export interface WorkspaceMemberWithProfile {
  user_id: string;
  role: WorkspaceRole;
  joined_at: string;
  email: string;
  full_name: string | null;
}

/**
 * Members of a workspace joined to their profiles. MUST be called with
 * a service-role client — the session client cannot read other users'
 * profiles under RLS (only own row + admins).
 */
export async function listWorkspaceMembersWithProfiles(
  admin: SupabaseClient,
  workspaceId: string
): Promise<WorkspaceMemberWithProfile[]> {
  const { data: members, error } = await admin
    .from("workspace_members")
    .select("user_id, role, joined_at")
    .eq("workspace_id", workspaceId)
    .order("joined_at", { ascending: true });
  if (error || !members) return [];
  const ids = (members as Array<{ user_id: string }>).map((m) => m.user_id);
  if (ids.length === 0) return [];
  const { data: profiles } = await admin
    .from("profiles")
    .select("id, email, full_name")
    .in("id", ids);
  const byId = new Map(
    ((profiles ?? []) as Array<{ id: string; email: string; full_name: string | null }>).map(
      (p) => [p.id, p]
    )
  );
  return (members as Array<{ user_id: string; role: WorkspaceRole; joined_at: string }>).map(
    (m) => ({
      user_id: m.user_id,
      role: m.role,
      joined_at: m.joined_at,
      email: byId.get(m.user_id)?.email ?? "",
      full_name: byId.get(m.user_id)?.full_name ?? null,
    })
  );
}

/** Best-effort audit write (service role). Never throws. */
export async function insertAuditLog(
  admin: SupabaseClient,
  entry: {
    actorId: string;
    workspaceId?: string | null;
    action: string;
    resource: string;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    const { error } = await admin.from("audit_logs").insert({
      actor_id: entry.actorId,
      workspace_id: entry.workspaceId ?? null,
      action: entry.action,
      resource: entry.resource,
      metadata: {
        ...(entry.metadata ?? {}),
        timestamp: new Date().toISOString(),
      },
    });
    if (error) console.error("[NxtSend] Audit log write failed:", error.message);
  } catch (err) {
    console.error("[NxtSend] Audit log write failed:", err);
  }
}

/** Best-effort persisted error-event write (service role). Never throws. */
export async function logErrorEvent(
  admin: SupabaseClient,
  entry: {
    userId?: string | null;
    workspaceId?: string | null;
    source: string;
    message: string;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    const { error } = await admin.from("error_events").insert({
      user_id: entry.userId ?? null,
      workspace_id: entry.workspaceId ?? null,
      source: entry.source,
      message: entry.message,
      details: entry.details ?? {},
    });
    if (error) console.error("[NxtSend] Error-event write failed:", error.message);
  } catch (err) {
    console.error("[NxtSend] Error-event write failed:", err);
  }
}

// ── Invite tokens (RBAC-04) ────────────────────────────────────────────────
// The raw token is shown to the inviter exactly once and never stored;
// only its SHA-256 hash is persisted, so a leaked database row cannot
// be used to accept an invite.

export function createInviteToken(): string {
  return randomBytes(32).toString("hex");
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface WorkspaceRow {
  id: string;
  owner_id: string;
  name: string;
  plan: string;
  status?: string;
  created_at: string;
  updated_at?: string;
}

/**
 * Deletes a workspace and its owned tenant data.
 *
 * What happens, in order:
 *  1. The Stripe subscription (if any) is cancelled via the Stripe
 *     client when one is supplied — the Stripe CUSTOMER is deliberately
 *     NOT deleted, so past charges stay refundable and billing history
 *     stays intact.
 *  2. The workspace row is deleted. Tenant tables (campaigns, leads,
 *     messages, workspace_members, subscriptions, workspace_invites)
 *     cascade via FK; `billing_events` has no workspace FK and
 *     `audit_logs.workspace_id` is a plain UUID, so billing history
 *     and the audit trail are RETAINED, not deleted.
 *
 * Callers must write their own audit entry BEFORE calling this (the
 * audit row keeps the deleted workspace's id as a plain value).
 */
export async function deleteWorkspaceAndBilling(
  admin: SupabaseClient,
  workspaceId: string,
  stripe: {
    subscriptions: { cancel: (id: string) => Promise<unknown> };
  } | null
): Promise<{ hadSubscription: boolean; stripeCancelled: boolean }> {
  const { data: sub } = await admin
    .from("subscriptions")
    .select("stripe_subscription_id")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  const stripeSubId = (sub as { stripe_subscription_id?: string | null } | null)
    ?.stripe_subscription_id;
  let stripeCancelled = false;
  if (stripeSubId && stripe) {
    try {
      await stripe.subscriptions.cancel(stripeSubId);
      stripeCancelled = true;
    } catch (err) {
      // A failed Stripe cancel must not block the workspace delete, but
      // it must be visible: record it and continue. The subscription
      // row cascades with the workspace, so Stripe is the only place a
      // live subscription could linger — the error event flags it.
      console.error("[NxtSend] Stripe cancel failed during workspace delete:", err);
      await logErrorEvent(admin, {
        workspaceId,
        source: "api/workspaces/delete",
        message: `Stripe subscription cancel failed for ${stripeSubId}`,
        details: { stripe_subscription_id: stripeSubId },
      });
    }
  }
  const { error } = await admin
    .from("workspaces")
    .delete()
    .eq("id", workspaceId);
  if (error) throw new Error(`Failed to delete workspace: ${error.message}`);
  return { hadSubscription: !!stripeSubId, stripeCancelled };
}
