/**
 * Fix-Team route tests: workspace create/list/switch/delete, invites,
 * member role change / removal, ownership transfer.
 *
 * Supabase clients are fixture-mocked (one shared in-memory fake for
 * the session and service-role clients); no network is touched.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { createFakeDb, type FakeDb } from "./fake-clients";

const OWNER = { id: "11111111-1111-4111-8111-111111111111", email: "owner@example.com" };
const ADMIN_USER = { id: "22222222-2222-4222-8222-222222222222", email: "admin@example.com" };
const MEMBER = { id: "33333333-3333-4333-8333-333333333333", email: "member@example.com" };
const OUTSIDER = { id: "44444444-4444-4334-8444-444444444444", email: "outsider@example.com" };

const WS1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const harness = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: () => harness.db,
  createAdminClient: () => harness.db,
}));

vi.mock("@/lib/billing/stripe-client", () => ({
  getStripeClient: () => null,
}));

import { GET as listGET, POST as createPOST } from "../route";
import { POST as switchPOST } from "../switch/route";
import { POST as invitePOST } from "../invites/route";
import { POST as acceptPOST } from "../invites/accept/route";
import { DELETE as revokeDELETE } from "../invites/[id]/route";
import { GET as membersGET, POST as membersPOST, DELETE as membersDELETE } from "../[id]/members/route";
import { POST as transferPOST } from "../[id]/transfer/route";
import { DELETE as workspaceDELETE } from "../[id]/route";

function req(url: string, body?: unknown, method = "POST"): NextRequest {
  return new NextRequest(url, {
    method,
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
      { id: OWNER.id, email: OWNER.email, full_name: "Owner One", role: "user" },
      { id: ADMIN_USER.id, email: ADMIN_USER.email, full_name: "Admin Two", role: "user" },
      { id: MEMBER.id, email: MEMBER.email, full_name: "Member Three", role: "user" },
      { id: OUTSIDER.id, email: OUTSIDER.email, full_name: "Outsider Four", role: "user" },
    ],
    workspaces: [
      { id: WS1, owner_id: OWNER.id, name: "First Workspace", plan: "free", status: "active", created_at: "2024-01-01T00:00:00.000Z" },
      { id: WS2, owner_id: OWNER.id, name: "Second Workspace", plan: "growth", status: "active", created_at: "2024-02-01T00:00:00.000Z" },
    ],
    workspace_members: [
      { workspace_id: WS1, user_id: OWNER.id, role: "owner", joined_at: "2024-01-01T00:00:00.000Z", workspaces: { id: WS1, name: "First Workspace", plan: "free", owner_id: OWNER.id, status: "active", created_at: "2024-01-01T00:00:00.000Z" } },
      { workspace_id: WS1, user_id: ADMIN_USER.id, role: "admin", joined_at: "2024-01-02T00:00:00.000Z" },
      { workspace_id: WS1, user_id: MEMBER.id, role: "member", joined_at: "2024-01-03T00:00:00.000Z" },
      { workspace_id: WS2, user_id: OWNER.id, role: "owner", joined_at: "2024-02-01T00:00:00.000Z", workspaces: { id: WS2, name: "Second Workspace", plan: "growth", owner_id: OWNER.id, status: "active", created_at: "2024-02-01T00:00:00.000Z" } },
    ],
    workspace_invites: [],
    audit_logs: [],
    subscriptions: [],
  };
}

beforeEach(() => {
  harness.db = createFakeDb(seed(), OWNER);
});

describe("workspace create / list / switch", () => {
  it("lists memberships earliest-first (deterministic resolution order)", async () => {
    const res = await listGET();
    expect(res.status).toBe(200);
    const body = await json(res);
    const list = body.workspaces as Array<Record<string, unknown>>;
    expect(list.map((w) => w.id)).toEqual([WS1, WS2]);
    expect(list[0].role).toBe("owner");
  });

  it("creates a workspace owned by the caller and audits it", async () => {
    const res = await createPOST(req("http://localhost/api/workspaces", { name: "New Co" }));
    expect(res.status).toBe(201);
    const body = await json(res);
    const ws = body.workspace as Record<string, unknown>;
    expect(ws.owner_id).toBe(OWNER.id);
    expect(ws.name).toBe("New Co");
    expect(harness.db.tables.audit_logs.some((a) => a.action === "WORKSPACE_CREATE")).toBe(true);
  });

  it("rejects an empty workspace name", async () => {
    const res = await createPOST(req("http://localhost/api/workspaces", { name: "  " }));
    expect(res.status).toBe(400);
  });

  it("switch refuses a workspace the caller is not a member of", async () => {
    const res = await switchPOST(req("http://localhost/api/workspaces/switch", { workspaceId: "no-such-ws" }));
    expect(res.status).toBe(403);
  });

  it("switch accepts a real membership", async () => {
    const res = await switchPOST(req("http://localhost/api/workspaces/switch", { workspaceId: WS2 }));
    expect(res.status).toBe(200);
    expect(((await json(res)).workspace as Record<string, unknown>).id).toBe(WS2);
  });
});

describe("invites", () => {
  async function createInvite(email = "new@example.com", role = "member") {
    const res = await invitePOST(
      req("http://localhost/api/workspaces/invites", { workspaceId: WS1, email, role })
    );
    expect(res.status).toBe(201);
    return (await json(res)) as {
      invite: Record<string, unknown>;
      acceptUrl: string;
      token: string;
    };
  }

  it("stores only the token hash, never the raw token", async () => {
    const { token } = await createInvite();
    const rows = harness.db.tables.workspace_invites;
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(createHash("sha256").update(token, "utf8").digest("hex"));
    expect(rows[0].token_hash).not.toBe(token);
    expect(rows[0].status).toBe("pending");
  });

  it("accept adds the invitee as a member and marks the invite accepted", async () => {
    const invitee = { id: "55555555-5555-4555-8555-555555555555", email: "newteammate@example.com" };
    const { token } = await createInvite(invitee.email);
    // The invitee signs in with the invited email address.
    harness.db.auth.getUser = async () => ({ data: { user: invitee }, error: null });
    const res = await acceptPOST(req("http://localhost/api/workspaces/invites/accept", { token }));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.workspaceId).toBe(WS1);
    expect(harness.db.tables.workspace_invites[0].status).toBe("accepted");
    expect(
      harness.db.tables.workspace_members.some(
        (m) => m.workspace_id === WS1 && m.user_id === invitee.id && m.role === "member"
      )
    ).toBe(true);
    expect(
      harness.db.tables.audit_logs.some((a) => a.action === "WORKSPACE_INVITE_ACCEPT")
    ).toBe(true);
  });

  it("accept rejects a signed-in user whose email does not match the invite", async () => {
    const { token } = await createInvite("someone-else@example.com");
    const res = await acceptPOST(req("http://localhost/api/workspaces/invites/accept", { token }));
    expect(res.status).toBe(403);
  });

  it("accept rejects an unknown token", async () => {
    const res = await acceptPOST(
      req("http://localhost/api/workspaces/invites/accept", { token: "deadbeef" })
    );
    expect(res.status).toBe(404);
  });

  it("accept rejects an expired invite and marks it expired", async () => {
    const token = "expired-token-0123456789abcdef";
    harness.db.tables.workspace_invites.push({
      id: "invite-expired",
      workspace_id: WS1,
      email: OWNER.email,
      role: "member",
      token_hash: createHash("sha256").update(token, "utf8").digest("hex"),
      expires_at: "2020-01-01T00:00:00.000Z",
      status: "pending",
      created_at: "2020-01-01T00:00:00.000Z",
    });
    const res = await acceptPOST(req("http://localhost/api/workspaces/invites/accept", { token }));
    expect(res.status).toBe(410);
    expect(harness.db.tables.workspace_invites[0].status).toBe("expired");
  });

  it("revoke blocks later acceptance", async () => {
    const invitee = { id: "66666666-6666-4666-8666-666666666666", email: "revoked@example.com" };
    const { invite, token } = await createInvite(invitee.email);
    const del = await revokeDELETE(new NextRequest("http://localhost/x"), {
      params: { id: String(invite.id) },
    });
    expect(del.status).toBe(200);
    harness.db.auth.getUser = async () => ({ data: { user: invitee }, error: null });
    const res = await acceptPOST(req("http://localhost/api/workspaces/invites/accept", { token }));
    expect(res.status).toBe(410);
  });

  it("invite refuses an existing member", async () => {
    const res = await invitePOST(
      req("http://localhost/api/workspaces/invites", { workspaceId: WS1, email: MEMBER.email, role: "member" })
    );
    expect(res.status).toBe(409);
  });

  it("members list returns real members from workspace_members + profiles", async () => {
    const res = await membersGET(new NextRequest("http://localhost/x"), { params: { id: WS1 } });
    expect(res.status).toBe(200);
    const body = await json(res);
    const members = body.members as Array<Record<string, unknown>>;
    expect(members.map((m) => m.email).sort()).toEqual([
      "admin@example.com",
      "member@example.com",
      "owner@example.com",
    ]);
    expect(members.find((m) => m.user_id === OWNER.id)?.role).toBe("owner");
  });
});

describe("member roles, removal, transfer, delete", () => {
  it("owner changes member → admin and the row persists", async () => {
    const res = await membersPOST(
      req("http://localhost/api/workspaces/x/members", { userId: MEMBER.id, role: "admin" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(200);
    const row = harness.db.tables.workspace_members.find(
      (m) => m.workspace_id === WS1 && m.user_id === MEMBER.id
    );
    expect(row?.role).toBe("admin");
  });

  it("owner role cannot be granted via role change (transfer only)", async () => {
    const res = await membersPOST(
      req("http://localhost/api/workspaces/x/members", { userId: MEMBER.id, role: "owner" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(400);
  });

  it("a non-owner cannot change roles", async () => {
    harness.db.auth.getUser = async () => ({ data: { user: MEMBER }, error: null });
    const res = await membersPOST(
      req("http://localhost/api/workspaces/x/members", { userId: ADMIN_USER.id, role: "member" }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(403);
  });

  it("owner removes a member and the row is gone", async () => {
    const res = await membersDELETE(
      req("http://localhost/api/workspaces/x/members", { userId: MEMBER.id }, "DELETE"),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(200);
    expect(
      harness.db.tables.workspace_members.some((m) => m.workspace_id === WS1 && m.user_id === MEMBER.id)
    ).toBe(false);
  });

  it("owner cannot remove themselves", async () => {
    const res = await membersDELETE(
      req("http://localhost/api/workspaces/x/members", { userId: OWNER.id }, "DELETE"),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(400);
  });

  it("transfer requires confirmation and moves owner_id + roles", async () => {
    const noConfirm = await transferPOST(
      req("http://localhost/api/workspaces/x/transfer", { newOwnerId: ADMIN_USER.id }),
      { params: { id: WS1 } }
    );
    expect(noConfirm.status).toBe(400);

    const res = await transferPOST(
      req("http://localhost/api/workspaces/x/transfer", { newOwnerId: ADMIN_USER.id, confirm: true }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(200);
    expect(harness.db.tables.workspaces.find((w) => w.id === WS1)?.owner_id).toBe(ADMIN_USER.id);
    expect(
      harness.db.tables.workspace_members.find((m) => m.workspace_id === WS1 && m.user_id === ADMIN_USER.id)?.role
    ).toBe("owner");
    expect(
      harness.db.tables.workspace_members.find((m) => m.workspace_id === WS1 && m.user_id === OWNER.id)?.role
    ).toBe("admin");
  });

  it("transfer to a non-member fails", async () => {
    const res = await transferPOST(
      req("http://localhost/api/workspaces/x/transfer", { newOwnerId: OUTSIDER.id, confirm: true }),
      { params: { id: WS1 } }
    );
    expect(res.status).toBe(404);
  });

  it("non-owner cannot delete the workspace", async () => {
    harness.db.auth.getUser = async () => ({ data: { user: MEMBER }, error: null });
    const res = await workspaceDELETE(new NextRequest("http://localhost/x"), { params: { id: WS1 } });
    expect(res.status).toBe(403);
  });

  it("owner deletes the workspace and the row is gone (billing history table untouched)", async () => {
    harness.db.tables.billing_events = [{ id: "evt-1", event_id: "evt_1", event_type: "x", payload: {} }];
    const res = await workspaceDELETE(new NextRequest("http://localhost/x"), { params: { id: WS2 } });
    expect(res.status).toBe(200);
    expect(harness.db.tables.workspaces.some((w) => w.id === WS2)).toBe(false);
    expect(harness.db.tables.billing_events).toHaveLength(1);
    expect(harness.db.tables.audit_logs.some((a) => a.action === "WORKSPACE_DELETE")).toBe(true);
  });
});
