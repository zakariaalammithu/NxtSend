import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { createRateLimiter } from "@/lib/admin/submissions-core";
import { clientKey } from "../route-helpers";

/**
 * The support routes rate-limit with the shared createRateLimiter
 * factory (per-process, best-effort on serverless — the documented
 * house caveat). These tests pin the trip behaviour at the exact
 * limits the support routes configure.
 */
describe("support rate limits (shared factory, route limits)", () => {
  it("conversation creation: 5 per IP per 10 minutes, then trips", () => {
    const limiter = createRateLimiter({ maxAttempts: 5, windowMs: 10 * 60 * 1000 });
    const now = Date.now();
    for (let i = 0; i < 5; i++) {
      expect(limiter.check("203.0.113.7", now)).toBe(true);
    }
    expect(limiter.check("203.0.113.7", now)).toBe(false);
    // A different IP is unaffected; the window resets after it passes.
    expect(limiter.check("203.0.113.8", now)).toBe(true);
    expect(limiter.check("203.0.113.7", now + 10 * 60 * 1000)).toBe(true);
  });

  it("message posting: 30 per conversation per 10 minutes, then trips", () => {
    const limiter = createRateLimiter({ maxAttempts: 30, windowMs: 10 * 60 * 1000 });
    const now = Date.now();
    for (let i = 0; i < 30; i++) {
      expect(limiter.check("conv-1", now)).toBe(true);
    }
    expect(limiter.check("conv-1", now)).toBe(false);
    expect(limiter.check("conv-2", now)).toBe(true);
  });

  it("escalation: 5 per conversation per hour, then trips", () => {
    const limiter = createRateLimiter({ maxAttempts: 5, windowMs: 60 * 60 * 1000 });
    const now = Date.now();
    for (let i = 0; i < 5; i++) {
      expect(limiter.check("conv-1", now)).toBe(true);
    }
    expect(limiter.check("conv-1", now)).toBe(false);
  });
});

/**
 * SEC-11: clientKey must not trust the spoofable first
 * x-forwarded-for entry. x-real-ip (set by the trusted proxy)
 * wins; otherwise the LAST hop is the one the proxy appended, so
 * it is the least spoofable of the client-supplied list.
 */
describe("clientKey (SEC-11)", () => {
  const keyReq = (headers: Record<string, string>) =>
    new NextRequest("https://nxtsend.test/api/support/conversations", { headers });

  it("prefers x-real-ip over x-forwarded-for", () => {
    expect(
      clientKey(
        keyReq({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "1.2.3.4, 5.6.7.8" })
      )
    ).toBe("203.0.113.7");
  });

  it("uses the LAST x-forwarded-for hop, not the spoofable first entry", () => {
    expect(clientKey(keyReq({ "x-forwarded-for": "1.2.3.4, 5.6.7.8, 9.10.11.12" }))).toBe(
      "9.10.11.12"
    );
  });

  it("a single hop is used as-is", () => {
    expect(clientKey(keyReq({ "x-forwarded-for": "1.2.3.4" }))).toBe("1.2.3.4");
  });

  it("no IP headers → 'unknown'", () => {
    expect(clientKey(keyReq({}))).toBe("unknown");
  });
});
