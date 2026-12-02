/**
 * Suspended-workspace write-blocking (ADM-02).
 *
 * Pins: isWorkspaceSuspended reads workspaces.status and is true
 * only for 'suspended'; requireWritableWorkspace returns a 403
 * NextResponse for a suspended workspace and null otherwise; a read
 * error fails open (logged) so a transient failure never wedges
 * every write.
 */
import { describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isWorkspaceSuspended,
  requireWritableWorkspace,
} from "../workspace";

function fakeClient(status: string | null, error?: { message: string }) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: error ? null : { status },
            error: error ?? null,
          }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
}

describe("isWorkspaceSuspended", () => {
  it("is true only when status is 'suspended'", async () => {
    expect(await isWorkspaceSuspended(fakeClient("suspended"), "ws-1")).toBe(true);
    expect(await isWorkspaceSuspended(fakeClient("active"), "ws-1")).toBe(false);
    expect(await isWorkspaceSuspended(fakeClient(null), "ws-1")).toBe(false);
  });

  it("fails open (false) when the status read errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await isWorkspaceSuspended(fakeClient("suspended", { message: "boom" }), "ws-1")
      ).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("requireWritableWorkspace", () => {
  it("returns a 403 response for a suspended workspace", async () => {
    const res = await requireWritableWorkspace(fakeClient("suspended"), "ws-1");
    expect(res).not.toBeNull();
    expect(res!.status).toBe(403);
    const body = (await res!.json()) as { code?: string };
    expect(body.code).toBe("workspace_suspended");
  });

  it("returns null for an active workspace", async () => {
    expect(await requireWritableWorkspace(fakeClient("active"), "ws-1")).toBeNull();
  });
});
