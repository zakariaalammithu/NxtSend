/**
 * Origin / Referer check tests (SEC-09).
 *
 * Same-origin requests pass; a present-but-foreign Origin or
 * Referer is refused; a request with neither header passes (curl /
 * server-to-server); a literal "null" Origin or an unparseable
 * value fails closed.
 */

import { describe, it, expect } from "vitest";
import { isSameOriginRequest, ownOrigins } from "../origin";

function req(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { method: "POST", headers });
}

describe("isSameOriginRequest", () => {
  it("allows a same-origin Origin header", () => {
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/integrations/hubspot/verify", {
          origin: "https://nxtsend.com",
        })
      )
    ).toBe(true);
  });

  it("allows a same-origin Referer when Origin is absent", () => {
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/integrations/hubspot/verify", {
          referer: "https://nxtsend.com/dashboard/integrations/hubspot",
        })
      )
    ).toBe(true);
  });

  it("allows a request with neither Origin nor Referer (non-browser client)", () => {
    expect(
      isSameOriginRequest(req("https://nxtsend.com/api/integrations/hubspot/verify"))
    ).toBe(true);
  });

  it("refuses a foreign Origin", () => {
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/integrations/hubspot/verify", {
          origin: "https://evil.example.com",
        })
      )
    ).toBe(false);
  });

  it("refuses a foreign Referer when Origin is absent", () => {
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/integrations/hubspot/verify", {
          referer: "https://evil.example.com/page",
        })
      )
    ).toBe(false);
  });

  it("refuses a same-host but different-scheme or different-port origin", () => {
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/x", { origin: "http://nxtsend.com" })
      )
    ).toBe(false);
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/x", { origin: "https://nxtsend.com:8443" })
      )
    ).toBe(false);
  });

  it("refuses a literal 'null' Origin and an unparseable Origin", () => {
    expect(
      isSameOriginRequest(req("https://nxtsend.com/api/x", { origin: "null" }))
    ).toBe(false);
    expect(
      isSameOriginRequest(req("https://nxtsend.com/api/x", { origin: "::::" }))
    ).toBe(false);
  });

  it("accepts an explicitly allowlisted origin", () => {
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/x", { origin: "https://preview.example.com" }),
        { allowList: ["https://preview.example.com"] }
      )
    ).toBe(true);
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/x", { origin: "https://other.example.com" }),
        { allowList: ["https://preview.example.com"] }
      )
    ).toBe(false);
  });

  it("prefers Origin over Referer when both are present", () => {
    // Foreign Origin + same-origin Referer → refused (Origin wins).
    expect(
      isSameOriginRequest(
        req("https://nxtsend.com/api/x", {
          origin: "https://evil.example.com",
          referer: "https://nxtsend.com/dashboard",
        })
      )
    ).toBe(false);
  });

  it("ownOrigins includes the request origin", () => {
    expect(ownOrigins(req("https://nxtsend.com/api/x"))).toContain(
      "https://nxtsend.com"
    );
  });
});
