/**
 * Adapter wiring tests (INT-01).
 *
 * The verify route must probe THROUGH the provider adapters (one
 * safe, read-only provider call with the workspace's decrypted
 * credential) instead of the separate verify.ts path, which 404s for
 * every Milestone-2 provider id. Global fetch is stubbed — no real
 * provider is called — and the test asserts the probe actually
 * reached the provider's base URL.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import {
  createMemoryProviderConnectionStore,
  upsertProviderConnection,
} from "@/lib/integrations/providers/connections";
import { probeProviderAdapter } from "@/lib/integrations-center/adapter-probe";

const WS = "ws-test-verify";

const PREVIOUS_KEY = process.env.TOKEN_ENCRYPTION_KEY;
beforeAll(() => {
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
});
afterAll(() => {
  if (PREVIOUS_KEY === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
  else process.env.TOKEN_ENCRYPTION_KEY = PREVIOUS_KEY;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("probeProviderAdapter (INT-01)", () => {
  it("probes HubSpot through its adapter: fetch reaches api.hubapi.com", async () => {
    const store = createMemoryProviderConnectionStore();
    await upsertProviderConnection(store, {
      workspaceId: WS,
      provider: "hubspot",
      authType: "oauth2",
      credentials: { accessToken: "tok_hubspot" },
    });
    const seen: string[] = [];
    const spy = vi.fn(async (url: string) => {
      seen.push(url);
      return jsonResponse({ portalId: 42 });
    });
    vi.stubGlobal("fetch", spy);

    const outcome = await probeProviderAdapter("hubspot", WS, store);

    expect(outcome?.status).toBe("Connected and Verified");
    expect(outcome?.ok).toBe(true);
    expect(outcome?.attempted).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe("https://api.hubapi.com/account-info/v3/details");
    expect(outcome?.message).toContain("portal 42");
  });

  it("reports Error when the provider rejects the credential (401)", async () => {
    const store = createMemoryProviderConnectionStore();
    await upsertProviderConnection(store, {
      workspaceId: WS,
      provider: "hubspot",
      authType: "oauth2",
      credentials: { accessToken: "bad-token" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ message: "unauthorized" }, 401))
    );

    const outcome = await probeProviderAdapter("hubspot", WS, store);

    expect(outcome?.status).toBe("Error");
    expect(outcome?.ok).toBe(false);
    expect(outcome?.attempted).toBe(true);
  });

  it("returns Not Connected (attempted: false) when no credential is stored", async () => {
    const store = createMemoryProviderConnectionStore();
    const spy = vi.fn(async () => jsonResponse({}));
    vi.stubGlobal("fetch", spy);

    const outcome = await probeProviderAdapter("hubspot", WS, store);

    expect(outcome?.status).toBe("Not Connected");
    expect(outcome?.attempted).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("probes a balance adapter (Hunter) through getCreditBalance", async () => {
    const store = createMemoryProviderConnectionStore();
    await upsertProviderConnection(store, {
      workspaceId: WS,
      provider: "hunter",
      authType: "api_key",
      credentials: { apiKey: "hunter-key" },
    });
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seen.push(url);
        return jsonResponse({
          data: { requests: { searches: { available: 137 } } },
        });
      })
    );

    const outcome = await probeProviderAdapter("hunter", WS, store);

    expect(outcome?.status).toBe("Connected and Verified");
    expect(outcome?.attempted).toBe(true);
    expect(seen[0]).toContain("hunter.io");
    expect(outcome?.message).toContain("137");
  });

  it("does NOT fake-verify a no-probe adapter (Apollo): Connected but Not Verified, no fetch", async () => {
    const store = createMemoryProviderConnectionStore();
    await upsertProviderConnection(store, {
      workspaceId: WS,
      provider: "apollo",
      authType: "api_key",
      credentials: { apiKey: "apollo-key" },
    });
    const spy = vi.fn(async () => jsonResponse({}));
    vi.stubGlobal("fetch", spy);

    const outcome = await probeProviderAdapter("apollo", WS, store);

    expect(outcome?.status).toBe("Connected but Not Verified");
    expect(outcome?.ok).toBe(false);
    expect(outcome?.attempted).toBe(false);
    expect(outcome?.message).toMatch(/no live probe exists/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("returns null for an id with no adapter probe (falls through to verify.ts)", async () => {
    const store = createMemoryProviderConnectionStore();
    const outcome = await probeProviderAdapter("zapier", WS, store);
    expect(outcome).toBeNull();
  });
});
