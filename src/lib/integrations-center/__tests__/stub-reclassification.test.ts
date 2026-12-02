/**
 * Stub reclassification snapshot (INT-02).
 *
 * Clearbit, Trigify, Weezly, Persana and Factors have no usable
 * public API, so they must not appear as connectable providers:
 *  - the providers registry drops them entirely (64 definitions);
 *  - the Center registry reclassifies Persana/Factors as
 *    "unsupported" (no documented public API) and keeps
 *    Clearbit/Trigify/Weezly as "info" with blocked copy — connect
 *    is disabled for all five;
 *  - SalesQL honestly states company enrichment is not offered.
 *
 * If a provider ever gains a real public API, this test must be
 * updated deliberately — not by accident.
 */

import { describe, it, expect } from "vitest";
import { PROVIDER_DEFINITIONS } from "@/lib/integrations/providers/registry";
import { getIntegrationDescriptor } from "@/lib/integrations-center/registry";

const REMOVED_STUBS = ["clearbit", "trigify", "weezly", "persana", "factors"];

describe("stub reclassification (INT-02)", () => {
  it("providers registry no longer lists the five stubs", () => {
    expect(PROVIDER_DEFINITIONS.length).toBe(64);
    for (const id of REMOVED_STUBS) {
      expect(
        PROVIDER_DEFINITIONS.find((d) => d.id === id),
        `${id} must not be a connectable provider`
      ).toBeUndefined();
    }
  });

  it("Center registry marks Persana + Factors unsupported (no public API)", () => {
    for (const id of ["persana", "factors"]) {
      const d = getIntegrationDescriptor(id);
      expect(d, `${id} descriptor`).not.toBeNull();
      expect(d?.kind).toBe("unsupported");
      expect(d?.tagline).toMatch(/^Unavailable — no public API/);
      expect(d?.envVars).toEqual([]);
      expect(d?.verifySupported).toBe(false);
      expect(d?.notImplementedNote).toMatch(/Not available/);
    }
  });

  it("Center registry keeps Clearbit/Trigify/Weezly as info with blocked copy", () => {
    for (const id of ["clearbit", "trigify", "weezly"]) {
      const d = getIntegrationDescriptor(id);
      expect(d, `${id} descriptor`).not.toBeNull();
      // The dashboard keys its disconnect copy off kind === "info";
      // changing these to "unsupported" would show the wrong copy.
      expect(d?.kind).toBe("info");
      expect(d?.verifySupported).toBe(false);
      expect(d?.description).toMatch(/no working connection/i);
      expect(d?.notImplementedNote).toMatch(/Not available/);
    }
  });

  it("SalesQL honestly states company enrichment is not offered", () => {
    const d = getIntegrationDescriptor("salesql");
    expect(d).not.toBeNull();
    expect(d?.troubleshooting.join(" ")).toMatch(
      /Company enrichment is not offered for SalesQL/
    );
  });

  it("RB2B stays connectable-shaped but webhook-only (INT-07, see registry test)", () => {
    const d = getIntegrationDescriptor("rb2b");
    expect(d).not.toBeNull();
    expect(d?.capabilities.join(" ")).toMatch(/Webhook-only/i);
  });
});
