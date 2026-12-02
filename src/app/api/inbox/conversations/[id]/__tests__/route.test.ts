/**
 * WF-11 — thread route forwards limit/offset to the repository and
 * returns the exact total, so the inbox UI can page a long thread
 * server-side instead of capping at the first 500 messages.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "../route";

const markRead = vi.fn(async () => 0);
const getThread = vi.fn(
  async (
    _ws: string,
    _id: string,
    opts?: { limit?: number; offset?: number }
  ): Promise<{
    conversation: { id: string };
    messages: Array<{ id: string }>;
    total: number;
  } | null> => ({
    conversation: { id: "conv_1" },
    messages: [{ id: "m1" }, { id: "m2" }].slice(
      opts?.offset ?? 0,
      (opts?.offset ?? 0) + (opts?.limit ?? 500)
    ),
    total: 602,
  })
);
const getUnreadConversationCount = vi.fn(async () => 0);

vi.mock("@/lib/server/inbox", () => ({
  resolveInboxContext: async () => ({
    ok: true as const,
    mode: "demo" as const,
    workspaceId: "ws_1",
    userId: null,
    repo: {
      markConversationRead: markRead,
      getThread,
      getUnreadConversationCount,
    },
  }),
}));

vi.mock("@/lib/email", () => ({
  getEmailState: () => "demo" as const,
}));

describe("GET /api/inbox/conversations/[id] (WF-11 paging)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards limit/offset and returns the total", async () => {
    const res = await GET(
      new Request(
        "http://localhost/api/inbox/conversations/conv_1?limit=50&offset=552"
      ),
      { params: { id: "conv_1" } }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      total: number;
      limit: number;
      offset: number;
    };
    expect(getThread).toHaveBeenCalledWith("ws_1", "conv_1", {
      limit: 50,
      offset: 552,
    });
    expect(body.total).toBe(602);
    expect(body.limit).toBe(50);
    expect(body.offset).toBe(552);
  });

  it("defaults to one 500-message page with no params", async () => {
    const res = await GET(
      new Request("http://localhost/api/inbox/conversations/conv_1"),
      { params: { id: "conv_1" } }
    );
    expect(res.status).toBe(200);
    expect(getThread).toHaveBeenCalledWith("ws_1", "conv_1", {
      limit: 500,
      offset: 0,
    });
  });

  it("clamps out-of-range values instead of erroring", async () => {
    const res = await GET(
      new Request(
        "http://localhost/api/inbox/conversations/conv_1?limit=99999&offset=-5"
      ),
      { params: { id: "conv_1" } }
    );
    expect(res.status).toBe(200);
    expect(getThread).toHaveBeenCalledWith("ws_1", "conv_1", {
      limit: 500,
      offset: 0,
    });
  });

  it("returns 404 when the thread does not exist", async () => {
    getThread.mockResolvedValueOnce(null);
    const res = await GET(
      new Request("http://localhost/api/inbox/conversations/nope"),
      { params: { id: "nope" } }
    );
    expect(res.status).toBe(404);
  });
});
