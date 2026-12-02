/**
 * AUTH-02: login-events write + 10-minute dedupe on
 * POST /api/workspaces/session-events.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeDb, type FakeDb } from "./fake-clients";

const USER = { id: "11111111-1111-4111-8111-111111111111", email: "user@example.com" };
const WS1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const harness = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: () => harness.db,
  createAdminClient: () => harness.db,
}));

import { POST } from "../session-events/route";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/workspaces/session-events", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "test-agent/1.0" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  harness.db = createFakeDb(
    {
      profiles: [{ id: USER.id, email: USER.email, full_name: "User", role: "user" }],
      workspaces: [{ id: WS1, owner_id: USER.id, name: "WS", plan: "free", created_at: "2024-01-01T00:00:00.000Z" }],
      workspace_members: [
        { workspace_id: WS1, user_id: USER.id, role: "owner", joined_at: "2024-01-01T00:00:00.000Z", workspaces: { id: WS1, name: "WS", plan: "free", owner_id: USER.id, created_at: "2024-01-01T00:00:00.000Z" } },
      ],
      login_events: [],
    },
    USER
  );
});

describe("POST /api/workspaces/session-events", () => {
  it("writes a login event with workspace + user agent", async () => {
    const res = await POST(req({ event: "login" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.recorded).toBe(true);
    const rows = harness.db.tables.login_events;
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(USER.id);
    expect(rows[0].workspace_id).toBe(WS1);
    expect(rows[0].event).toBe("login");
    expect(rows[0].user_agent).toBe("test-agent/1.0");
  });

  it("dedupes a second login within 10 minutes", async () => {
    const first = await POST(req({ event: "login" }));
    expect(first.status).toBe(200);
    const second = await POST(req({ event: "login" }));
    expect(second.status).toBe(200);
    expect(((await second.json()) as Record<string, unknown>).deduped).toBe(true);
    expect(harness.db.tables.login_events).toHaveLength(1);
  });

  it("a logout event is recorded separately from a login", async () => {
    await POST(req({ event: "login" }));
    const res = await POST(req({ event: "logout" }));
    expect(res.status).toBe(200);
    expect(harness.db.tables.login_events).toHaveLength(2);
  });

  it("refuses unauthenticated callers", async () => {
    harness.db.auth.getUser = async () => ({ data: { user: null }, error: null });
    const res = await POST(req({ event: "login" }));
    expect(res.status).toBe(401);
    expect(harness.db.tables.login_events).toHaveLength(0);
  });
});
