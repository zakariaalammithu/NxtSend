/**
 * CSP header test (SEC-09).
 *
 * Asserts next.config.mjs emits an enforcing Content-Security-Policy
 * on every route, covering the script/style/font sources the app
 * actually needs (Next.js inline scripts, Meta Pixel, Google Fonts)
 * and locking down the rest. This is a header-presence test — runtime
 * violation-freedom needs a browser pass (see next.config.mjs).
 */

import { describe, it, expect } from "vitest";
import nextConfig from "../../../../next.config.mjs";

describe("Content-Security-Policy header", () => {
  it("emits an enforcing CSP on every route", async () => {
    const routes = await (
      nextConfig as unknown as {
        headers: () => Promise<
          Array<{ source: string; headers: Array<{ key: string; value: string }> }>
        >;
      }
    ).headers();
    const root = routes.find((r) => r.source === "/:path*");
    expect(root).toBeDefined();
    const csp = root?.headers.find((h) => h.key === "Content-Security-Policy");
    expect(csp).toBeDefined();
    const value = csp?.value ?? "";
    // Enforcing, not report-only.
    expect(value).not.toContain("report-only");
    expect(value).toContain("default-src 'self'");
    // The app's real script sources: Next.js inline bootstrap +
    // Meta Pixel.
    expect(value).toContain("script-src 'self' 'unsafe-inline'");
    expect(value).toContain("https://connect.facebook.net");
    // The app's real style/font sources: inline styles + Google Fonts.
    expect(value).toContain("style-src 'self' 'unsafe-inline'");
    expect(value).toContain("https://fonts.googleapis.com");
    expect(value).toContain("https://fonts.gstatic.com");
    // Lockdown directives.
    expect(value).toContain("object-src 'none'");
    expect(value).toContain("base-uri 'self'");
    expect(value).toContain("frame-ancestors 'self'");
    // No unsafe-eval: production Next.js does not need it.
    expect(value).not.toContain("'unsafe-eval'");
  });
});
