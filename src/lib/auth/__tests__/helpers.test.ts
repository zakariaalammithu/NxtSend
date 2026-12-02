/**
 * Suspension helpers (SEC-03).
 *
 * Pins: isUserSuspended reads profiles.status (suspended → true,
 * anything else / no row → false, read error → false, never
 * throws); getCurrentUser returns null for a suspended profile so
 * a live session stops working immediately, and returns the
 * profile for an active user.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const serverClient = vi.hoisted(() => ({
  client: null as unknown as SupabaseClient | null,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => serverClient.client,
}));

import { isUserSuspended, getCurrentUser } from "../helpers";

function profilesClient(status: string | null, row: boolean = true) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: row ? (status === null ? null : { status }) : null,
          }),
          single: async () => ({
            data: row
              ? {
                  id: "user-1",
                  email: "ada@example.com",
                  full_name: "Ada",
                  avatar_url: null,
                  role: "user",
                  status,
                  created_at: "2026-01-01T00:00:00Z",
                }
              : null,
            error: row ? null : { message: "not found" },
          }),
        }),
      }),
    }),
    auth: {
      getUser: async () => ({
        data: { user: { id: "user-1", email: "ada@example.com", created_at: "2026-01-01T00:00:00Z" } },
        error: null,
      }),
    },
  } as unknown as SupabaseClient;
}

const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"];
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  // Non-demo mode: getCurrentUser must reach the mocked server
  // client instead of returning the demo profile.
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fixture-anon-key";
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  serverClient.client = null;
});

describe("isUserSuspended", () => {
  it("suspended profile → true", async () => {
    expect(await isUserSuspended(profilesClient("suspended"), "user-1")).toBe(true);
  });

  it("active profile → false", async () => {
    expect(await isUserSuspended(profilesClient("active"), "user-1")).toBe(false);
  });

  it("no profile row → false (fail-open on the read)", async () => {
    expect(await isUserSuspended(profilesClient(null, false), "user-1")).toBe(false);
  });

  it("read error → false, never throws", async () => {
    const throwing = {
      from: () => {
        throw new Error("db down");
      },
    } as unknown as SupabaseClient;
    expect(await isUserSuspended(throwing, "user-1")).toBe(false);
  });
});

describe("getCurrentUser (SEC-03)", () => {
  it("returns null when the profile is suspended — the live session stops", async () => {
    serverClient.client = profilesClient("suspended");
    expect(await getCurrentUser()).toBeNull();
  });

  it("returns the profile when the account is active", async () => {
    serverClient.client = profilesClient("active");
    const user = await getCurrentUser();
    expect(user).not.toBeNull();
    expect(user?.id).toBe("user-1");
    expect(user?.role).toBe("user");
  });
});
