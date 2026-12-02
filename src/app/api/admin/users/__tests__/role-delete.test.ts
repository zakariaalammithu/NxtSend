/**
 * Fix-Team admin tests: role change matrix, user delete ownership
 * block, password-reset email, session revocation + login events.
 *
 * The admin gate, Supabase admin client and Stripe client are
 * fixture-mocked; no network is touched.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { createFakeDb, type FakeDb } from "@/app/api/workspaces/__tests__/fake-clients";

const SUPER = { id: "11111111-1111-4111-8111-111111111111", email: "super@example.com", role: "super_admin" as const, status: "active" as const };
const ADMIN = { id: "22222222-2222-4222-8222-222222222222", email: "admin@example.com", role: "admin" as const, status: "active" as const };
const USER1 = { id: "33333333-3333-4333-8333-333333333333", email: "user1@example.com" };
const USER2 = { id: "44444444-4444-4334-8444-444444444444", email: "user2@example.com" };

const WS1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type Gate =
  | { caller: { id: string; email: string; role: string; status: string } }
  | { response: NextResponse };

const harness = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  gate: null as unknown as Gate,
  stripe: null as unknown as {
    subscriptions: { cancel: (...args: unknown[]) => Promise<unknown> };
    refunds: { create: (...args: unknown[]) => Promise<unknown> };
  } | null,
  stripeCalls: [] as Array<{ method: string; args: unknown }>,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: () => harness.db,
  createAdminClient: () => harness.db,
}));

vi.mock("@/lib/admin/server-auth", () => ({
  requireAdminApi: async () => harness.gate,
  requireSuperAdminApi: async () =>
    "caller" in harness.gate && harness.gate.caller.role === "super_admin"
      ? harness.gate
      : {
          response: NextResponse.json(
            { error: "Forbidden: super-admin role required" },
            { status: 403 }
          ),
        },
}));

vi.mock("@/lib/billing/stripe-client", () => ({
  getStripeClient: () => harness.stripe,
}));

import { POST as rolePOST } from "@/app/api/admin/users/role/route";
import { DELETE as userDELETE } from "@/app/api/admin/users/[id]/route";
import { POST as resetPOST } from "@/app/api/admin/users/[id]/reset-password/route";
import { GET as sessionsGET, POST as sessionsPOST } from "@/app/api/admin/sessions/route";
import { POST as planPOST } from "@/app/api/admin/workspaces/[id]/plan/route";

function req(url: string, body?: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json(res: NextResponse): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

function seed() {
  return {
    profiles: [
      { id: SUPER.id, email: SUPER.email, full_name: "Super", role: "super_admin", status: "active", created_at: "2024-01-01T00:00:00.000Z" },
      { id: ADMIN.id, email: ADMIN.email, full_name: "Admin", role: "admin", status: "active", created_at: "2024-01-01T00:00:00.000Z" },
      { id: USER1.id, email: USER1.email, full_name: "User One", role: "user", status: "active", created_at: "2024-01-02T00:00:00.000Z" },
      { id: USER2.id, email: USER2.email, full_name: "User Two", role: "admin", status: "active", created_at: "2024-01-03T00:00:00.000Z" },
    ],
    workspaces: [
      { id: WS1, owner_id: USER1.id, name: "User1 Workspace", plan: "free", status: "active", created_at: "2024-01-02T00:00:00.000Z" },
    ],
    workspace_members: [
      { workspace_id: WS1, user_id: USER1.id, role: "owner", joined_at: "2024-01-02T00:00:00.000Z" },
    ],
    subscriptions: [
      { workspace_id: WS1, plan: "free", status: "active", stripe_subscription_id: "sub_live_123", stripe_customer_id: "cus_123" },
    ],
    audit_logs: [],
    login_events: [],
    error_events: [],
  };
}

function asSuper() {
  harness.gate = { caller: { ...SUPER } };
}
function asAdmin() {
  harness.gate = { caller: { ...ADMIN } };
}

beforeEach(() => {
  harness.db = createFakeDb(seed(), SUPER);
  harness.stripeCalls = [];
  harness.stripe = {
    subscriptions: {
      cancel: async (...args: unknown[]) => {
        harness.stripeCalls.push({ method: "subscriptions.cancel", args });
        return { id: "sub_live_123", status: "canceled" };
      },
    },
    refunds: {
      create: async (...args: unknown[]) => {
        harness.stripeCalls.push({ method: "refunds.create", args });
        return { id: "re_123", status: "succeeded" };
      },
    },
  };
  asSuper();
});

describe("POST /api/admin/users/role", () => {
  it("super_admin promotes user → admin and audits it", async () => {
    const res = await rolePOST(req("http://localhost/api/admin/users/role", { userId: USER1.id, role: "admin" }));
    expect(res.status).toBe(200);
    expect(harness.db.tables.profiles.find((p) => p.id === USER1.id)?.role).toBe("admin");
    expect(harness.db.tables.audit_logs.some((a) => a.action === "USER_ROLE_CHANGE")).toBe(true);
  });

  it("plain admin cannot promote to admin", async () => {
    asAdmin();
    const res = await rolePOST(req("http://localhost/api/admin/users/role", { userId: USER1.id, role: "admin" }));
    expect(res.status).toBe(403);
    expect(harness.db.tables.profiles.find((p) => p.id === USER1.id)?.role).toBe("user");
  });

  it("plain admin cannot demote an admin to user", async () => {
    asAdmin();
    const res = await rolePOST(req("http://localhost/api/admin/users/role", { userId: USER2.id, role: "user" }));
    expect(res.status).toBe(403);
  });

  it("super_admin can demote an admin to user", async () => {
    const res = await rolePOST(req("http://localhost/api/admin/users/role", { userId: USER2.id, role: "user" }));
    expect(res.status).toBe(200);
    expect(harness.db.tables.profiles.find((p) => p.id === USER2.id)?.role).toBe("user");
  });

  it("self role change is blocked (self-demotion)", async () => {
    const res = await rolePOST(req("http://localhost/api/admin/users/role", { userId: SUPER.id, role: "admin" }));
    expect(res.status).toBe(400);
  });

  it("unknown user → 404", async () => {
    // A well-formed but unknown UUID reaches the lookup (404). A
    // malformed id never gets there — SEC-07 validation 400s it.
    const res = await rolePOST(
      req("http://localhost/api/admin/users/role", {
        userId: "99999999-9999-4999-8999-999999999999",
        role: "admin",
      })
    );
    expect(res.status).toBe(404);
  });

  it("malformed user id → 400 (SEC-07 validation, before any lookup)", async () => {
    const res = await rolePOST(req("http://localhost/api/admin/users/role", { userId: "no-such", role: "admin" }));
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/admin/users/[id]", () => {
  it("blocks deletion while the user owns a workspace (409 + list)", async () => {
    const res = await userDELETE(new NextRequest("http://localhost/x"), { params: { id: USER1.id } });
    expect(res.status).toBe(409);
    const body = await json(res);
    expect((body.ownedWorkspaces as Array<Record<string, unknown>>).map((w) => w.id)).toEqual([WS1]);
    expect(harness.db.authCalls.deleteUserIds).toEqual([]);
  });

  it("deletes a user with no workspaces and audits it", async () => {
    const res = await userDELETE(new NextRequest("http://localhost/x"), { params: { id: USER2.id } });
    expect(res.status).toBe(200);
    expect(harness.db.authCalls.deleteUserIds).toEqual([USER2.id]);
    expect(harness.db.tables.audit_logs.some((a) => a.action === "USER_DELETE")).toBe(true);
  });

  it("cannot delete the last super_admin", async () => {
    const res = await userDELETE(new NextRequest("http://localhost/x"), { params: { id: SUPER.id } });
    expect(res.status).toBe(400);
  });

  it("self-delete is blocked", async () => {
    asAdmin();
    const res = await userDELETE(new NextRequest("http://localhost/x"), { params: { id: ADMIN.id } });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/admin/users/[id]/reset-password", () => {
  it("sends the reset email via Supabase Auth and audits it", async () => {
    const res = await resetPOST(new NextRequest("http://localhost/x"), { params: { id: USER1.id } });
    expect(res.status).toBe(200);
    expect(harness.db.authCalls.resetPasswordEmails).toEqual([USER1.email]);
    expect(
      harness.db.tables.audit_logs.some((a) => a.action === "USER_PASSWORD_RESET_REQUESTED")
    ).toBe(true);
  });

  it("unknown user → 404", async () => {
    const res = await resetPOST(new NextRequest("http://localhost/x"), { params: { id: "no-such" } });
    expect(res.status).toBe(404);
  });
});

describe("POST /api/admin/workspaces/[id]/plan (mocked Stripe)", () => {
  it("grant comps a plan without touching Stripe", async () => {
    const res = await planPOST(
      req("http://localhost/api/admin/workspaces/x/plan", { action: "grant", plan: "growth" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.comp).toBe(true);
    expect(harness.db.tables.subscriptions.find((s) => s.workspace_id === WS1)?.plan).toBe("growth");
    expect(harness.stripeCalls).toEqual([]);
  });

  it("cancel calls Stripe and flips the row to canceled", async () => {
    const res = await planPOST(
      req("http://localhost/api/admin/workspaces/x/plan", { action: "cancel" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(200);
    expect(harness.stripeCalls.some((c) => c.method === "subscriptions.cancel")).toBe(true);
    expect(harness.db.tables.subscriptions.find((s) => s.workspace_id === WS1)?.status).toBe("canceled");
  });

  it("cancel without Stripe configured → 503 and the row is untouched", async () => {
    harness.stripe = null;
    const res = await planPOST(
      req("http://localhost/api/admin/workspaces/x/plan", { action: "cancel" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(503);
    expect(harness.db.tables.subscriptions.find((s) => s.workspace_id === WS1)?.status).toBe("active");
  });

  it("refund calls Stripe with the payment intent and audits it", async () => {
    const res = await planPOST(
      req("http://localhost/api/admin/workspaces/x/plan", { action: "refund", paymentIntentId: "pi_123" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(200);
    expect(harness.stripeCalls.some((c) => c.method === "refunds.create")).toBe(true);
    expect(harness.db.tables.audit_logs.some((a) => a.action === "PLAN_REFUND")).toBe(true);
  });

  it("refund without a payment intent → 400", async () => {
    const res = await planPOST(
      req("http://localhost/api/admin/workspaces/x/plan", { action: "refund" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(400);
  });

  it("plain admin cannot use plan actions (super_admin only)", async () => {
    asAdmin();
    const res = await planPOST(
      req("http://localhost/api/admin/workspaces/x/plan", { action: "grant", plan: "growth" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(403);
  });
});

describe("admin sessions (AUTH-02 / ADM-06)", () => {
  it("revoke signs the user out via auth.admin, writes a login event and audits", async () => {
    const res = await sessionsPOST(req("http://localhost/api/admin/sessions", { userId: USER1.id }));
    expect(res.status).toBe(200);
    expect(harness.db.authCalls.signOutUserIds).toEqual([USER1.id]);
    expect(
      harness.db.tables.login_events.some(
        (e) => e.user_id === USER1.id && e.event === "session_revoked"
      )
    ).toBe(true);
    expect(
      harness.db.tables.audit_logs.some((a) => a.action === "ADMIN_SESSION_REVOKE")
    ).toBe(true);
  });

  it("revoke refuses self-revocation", async () => {
    const res = await sessionsPOST(req("http://localhost/api/admin/sessions", { userId: SUPER.id }));
    expect(res.status).toBe(400);
    expect(harness.db.authCalls.signOutUserIds).toEqual([]);
  });

  it("timeline merges login events and audit rows newest-first", async () => {
    harness.db.tables.login_events.push({
      id: "le-1", user_id: USER1.id, workspace_id: WS1, event: "login",
      ip: "1.2.3.4", user_agent: "test-agent", created_at: "2024-03-02T00:00:00.000Z",
    });
    harness.db.tables.audit_logs.push({
      id: "al-1", actor_id: USER1.id, workspace_id: WS1, action: "WORKSPACE_CREATE",
      resource: `workspace:${WS1}`, metadata: {}, created_at: "2024-03-01T00:00:00.000Z",
    });
    const res = await sessionsGET(
      new NextRequest(`http://localhost/api/admin/sessions?userId=${USER1.id}`)
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    const timeline = body.timeline as Array<Record<string, unknown>>;
    expect(timeline.map((t) => t.kind)).toEqual(["login_event", "audit"]);
    expect(timeline[0].label).toContain("login");
  });

  it("error view returns persisted error events", async () => {
    harness.db.tables.error_events.push({
      id: "ee-1", user_id: null, workspace_id: WS1, source: "api/admin/plan",
      message: "Stripe cancel failed", details: {}, created_at: "2024-03-02T00:00:00.000Z",
    });
    const res = await sessionsGET(new NextRequest("http://localhost/api/admin/sessions?view=errors"));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect((body.errors as Array<Record<string, unknown>>).map((e) => e.source)).toEqual([
      "api/admin/plan",
    ]);
  });
});
