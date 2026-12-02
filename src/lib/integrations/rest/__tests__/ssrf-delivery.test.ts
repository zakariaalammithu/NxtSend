/**
 * SSRF delivery tests (SEC-05 + SEC-18).
 *
 * The guard (fetchWithSsrfGuard, src/lib/integrations/rest/outbox.ts):
 * fetches with redirect:"manual", follows at most 5 hops, re-validates
 * every hop URL with the platform validator, and resolves every hop's
 * hostname at delivery time — refusing the delivery when any resolved
 * address is private/reserved or the hostname does not resolve.
 * All network is mocked (fetch stub + injected DNS resolver): no real
 * DNS, no real HTTP.
 */

import { describe, it, expect, vi } from "vitest";
import {
  fetchWithSsrfGuard,
  attemptPlatformDelivery,
  validatePlatformTargetUrl,
  InMemoryPlatformStore,
  subscribePlatformWebhook,
  enqueuePlatformEvent,
  type DnsResolver,
} from "../outbox";
import { buildEventEnvelope } from "../events";

const WS = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";

/** Every hostname resolves to a public IP (literal IPs resolve to themselves). */
const publicResolver: DnsResolver = async (host) =>
  /^\d+\.\d+\.\d+\.\d+$/.test(host) ? [host] : ["93.184.216.34"];

/** The hook host resolves to a private IP (DNS rebinding / bad DNS). */
const privateResolver: DnsResolver = async () => ["10.0.0.5"];

/** The hostname does not resolve at all. */
const failingResolver: DnsResolver = async () => {
  throw new Error("ENOTFOUND");
};

const n8nValidate = (url: string) => validatePlatformTargetUrl("n8n", url);

function response(status: number, location?: string): Response {
  return new Response(null, {
    status,
    headers: location ? { location } : undefined,
  });
}

describe("fetchWithSsrfGuard", () => {
  it("follows a redirect to a public URL and passes redirect:'manual'", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      if (url === "https://hook.example.com/in") return response(302, "https://hook2.example.com/in");
      if (url === "https://hook2.example.com/in") return response(200);
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://hook.example.com/in",
      { method: "POST", body: "{}" },
      { fetchFn, resolveHost: publicResolver, validateUrl: n8nValidate }
    );
    expect(result.ok).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("resolves a relative redirect against the current URL", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === "https://hook.example.com/in") return response(302, "/moved");
      if (url === "https://hook.example.com/moved") return response(200);
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://hook.example.com/in",
      { method: "POST" },
      { fetchFn, resolveHost: publicResolver, validateUrl: n8nValidate }
    );
    expect(result.ok).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("refuses a redirect to a private IP and never fetches it", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === "https://hook.example.com/in") {
        return response(302, "https://169.254.169.254/latest/meta-data/");
      }
      throw new Error(`must not fetch ${url}`);
    }) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://hook.example.com/in",
      { method: "POST" },
      { fetchFn, resolveHost: publicResolver, validateUrl: n8nValidate }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/private|loopback/i);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect to a URL the validator rejects (query string)", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === "https://hook.example.com/in") {
        return response(302, "https://hook2.example.com/in?token=abc");
      }
      throw new Error(`must not fetch ${url}`);
    }) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://hook.example.com/in",
      { method: "POST" },
      { fetchFn, resolveHost: publicResolver, validateUrl: n8nValidate }
    );
    expect(result.ok).toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("refuses when the hostname resolves to a private address", async () => {
    const fetchFn = vi.fn(async () => response(200)) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://hook.example.com/in",
      { method: "POST" },
      { fetchFn, resolveHost: privateResolver, validateUrl: n8nValidate }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/private or loopback/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refuses when the hostname does not resolve", async () => {
    const fetchFn = vi.fn(async () => response(200)) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://hook.example.com/in",
      { method: "POST" },
      { fetchFn, resolveHost: failingResolver, validateUrl: n8nValidate }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/Could not resolve/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refuses a literal private IP without fetching", async () => {
    const fetchFn = vi.fn(async () => response(200)) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://10.1.2.3/hook",
      { method: "POST" },
      { fetchFn, resolveHost: publicResolver, validateUrl: n8nValidate }
    );
    expect(result.ok).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("stops after the redirect cap", async () => {
    const fetchFn = vi.fn(async () => response(302, "https://hook.example.com/loop")) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://hook.example.com/in",
      { method: "POST" },
      { fetchFn, resolveHost: publicResolver, validateUrl: n8nValidate, maxRedirects: 2 }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/Too many redirects/);
    expect(fetchFn).toHaveBeenCalledTimes(3); // initial + 2 hops
  });

  it("returns a 3xx without Location as-is (caller treats it as failure)", async () => {
    const fetchFn = vi.fn(async () => response(302)) as unknown as typeof fetch;
    const result = await fetchWithSsrfGuard(
      "https://hook.example.com/in",
      { method: "POST" },
      { fetchFn, resolveHost: publicResolver, validateUrl: n8nValidate }
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.response.status).toBe(302);
  });
});

describe("attemptPlatformDelivery through the guard", () => {
  it("records a failed attempt (with backoff) when the target 302s to a private IP", async () => {
    const store = new InMemoryPlatformStore("n8n");
    const created = await subscribePlatformWebhook(store, "n8n", WS, USER, {
      event: "lead.created",
      target_url: "https://hook.example.com/in",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const [delivery] = await enqueuePlatformEvent(
      store,
      buildEventEnvelope("lead.created", WS, { leadId: "l1" })
    );
    const fetchFn = vi.fn(async (url: string) => {
      if (url === "https://hook.example.com/in") {
        return response(302, "https://169.254.169.254/latest/meta-data/");
      }
      throw new Error(`must not fetch ${url}`);
    }) as unknown as typeof fetch;
    const result = await attemptPlatformDelivery(
      { store, fetchFn, resolveHost: publicResolver },
      delivery
    );
    expect(result.status).toBe("failed");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const row = await store.getDelivery(delivery.id);
    // The hop validator refuses the literal private IP before DNS.
    expect(row?.last_error).toMatch(/must be a public host/);
    expect(row?.next_retry_at).not.toBeNull();
  });

  it("delivers when the redirect chain stays public", async () => {
    const store = new InMemoryPlatformStore("n8n");
    const created = await subscribePlatformWebhook(store, "n8n", WS, USER, {
      event: "lead.created",
      target_url: "https://hook.example.com/in",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const [delivery] = await enqueuePlatformEvent(
      store,
      buildEventEnvelope("lead.created", WS, { leadId: "l1" })
    );
    const fetchFn = vi.fn(async (url: string) => {
      if (url === "https://hook.example.com/in") return response(302, "/moved");
      if (url === "https://hook.example.com/moved") return response(200);
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
    const result = await attemptPlatformDelivery(
      { store, fetchFn, resolveHost: publicResolver },
      delivery
    );
    expect(result.status).toBe("delivered");
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe("validatePlatformTargetUrl — SSRF ranges (SEC-05/SEC-18)", () => {
  it("rejects IPv6 ULA / link-local, CGNAT, and non-decimal encodings", () => {
    expect(validatePlatformTargetUrl("n8n", "https://[fd00::1]/webhook/x").ok).toBe(false);
    expect(validatePlatformTargetUrl("n8n", "https://[fe80::1]/webhook/x").ok).toBe(false);
    expect(validatePlatformTargetUrl("n8n", "https://100.64.0.1/webhook/x").ok).toBe(false);
    expect(validatePlatformTargetUrl("n8n", "https://2130706433/webhook/x").ok).toBe(false);
    expect(validatePlatformTargetUrl("n8n", "https://0x7f.0.0.1/webhook/x").ok).toBe(false);
    expect(validatePlatformTargetUrl("n8n", "https://0177.0.0.1/webhook/x").ok).toBe(false);
    expect(validatePlatformTargetUrl("n8n", "https://127.1/webhook/x").ok).toBe(false);
    expect(validatePlatformTargetUrl("n8n", "https://[::ffff:127.0.0.1]/webhook/x").ok).toBe(false);
    expect(validatePlatformTargetUrl("n8n", "https://8.8.8.8/webhook/x").ok).toBe(true);
    expect(validatePlatformTargetUrl("n8n", "https://[2606:4700:4700::1111]/webhook/x").ok).toBe(true);
  });
});
