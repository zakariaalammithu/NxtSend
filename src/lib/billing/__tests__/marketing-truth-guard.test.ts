/**
 * Marketing-truth grep guard (Fix-Bill).
 *
 * Asserts the removed claims never come back in marketing/support copy
 * (BILL-01, BILL-02, UI-03..UI-08, UI-14..UI-17):
 *  - no "14-day" trial, no "per seat" pricing, no "$387" avatar price,
 *    no InMail claims, no split-testing ("A/B") claims;
 *  - no password-free sign-in, blocklist, video-message or
 *    "Book a call" claims;
 *  - "white-label" and "Sales Navigator" may appear ONLY inside an
 *    honest denial ("not something we offer (today)" /
 *    "not a fully white-labelled product today") — never as a selling
 *    claim.
 *
 * NOTE: this test scans source files, not the test itself — the
 * forbidden strings appear here as test data by design. Files outside
 * Fix-Bill ownership (e.g. the signup form, the pricing layout, the
 * Terms page) are NOT scanned here; see the Fix-Bill report for the
 * out-of-scope leftovers.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const COPY_FILES = [
  "src/lib/billing/plans.ts",
  "src/lib/marketing-prices.ts",
  "src/lib/support/seeds.ts",
  "src/app/(marketing)/pricing/page.tsx",
  "src/app/(marketing)/page.tsx",
  "src/app/(marketing)/avatars/page.tsx",
  "src/app/(marketing)/agency/page.tsx",
  "src/app/(marketing)/support/page.tsx",
  "src/components/marketing/PricingCards.tsx",
  "src/components/marketing/HomePricing.tsx",
  "src/components/marketing/CompareTableHead.tsx",
  "src/components/marketing/AgencyPricing.tsx",
  "src/components/marketing/BentoFeatures.tsx",
];

const LOGIC_FILES = [
  "src/lib/billing/webhook.ts",
  "src/app/api/billing/checkout/route.ts",
  "src/lib/admin/platform-server.ts",
  "src/app/(admin)/admin/subscriptions/page.tsx",
  "src/app/(admin)/admin/page.tsx",
];

function read(file: string): string {
  return readFileSync(join(process.cwd(), file), "utf8");
}

/** Hard-forbidden anywhere in the scanned files (case-insensitive). */
const HARD_FORBIDDEN = [
  "14-day",
  "14 day",
  "per seat",
  "$387",
  "inmail",
  "password-free",
  "passwordless",
  "blocklist",
  "video messages",
  "book a call",
  "book an agency call",
  "rent an avatar",
  "ordered inside the app",
  "$499",
  "20 seats",
  "a/b",
];

/** Allowed only inside an honest denial (checked in a ±500-char window). */
const DENIAL_ONLY = ["white-label", "white label", "sales navigator"];
const DENIAL_PHRASES = [
  "not something we offer today",
  "not something we offer",
  "not a fully white-labelled product today",
];

describe("Fix-Bill marketing-truth grep guard", () => {
  it("no removed claim remains in marketing/support copy", () => {
    for (const file of COPY_FILES) {
      const text = read(file);
      const lower = text.toLowerCase();
      for (const needle of HARD_FORBIDDEN) {
        expect(
          lower.includes(needle.toLowerCase()),
          `${file} still contains removed claim ${JSON.stringify(needle)}`
        ).toBe(false);
      }
    }
  });

  it("no removed claim remains in the billing/admin files touched by this wave", () => {
    for (const file of LOGIC_FILES) {
      const text = read(file);
      const lower = text.toLowerCase();
      for (const needle of HARD_FORBIDDEN) {
        expect(
          lower.includes(needle.toLowerCase()),
          `${file} still contains removed claim ${JSON.stringify(needle)}`
        ).toBe(false);
      }
    }
  });

  it("white-label / Sales Navigator appear only as honest denials, never as selling claims", () => {
    for (const file of COPY_FILES) {
      const text = read(file);
      const lower = text.toLowerCase();
      for (const needle of DENIAL_ONLY) {
        let index = lower.indexOf(needle);
        while (index !== -1) {
          const window = lower.slice(Math.max(0, index - 500), index + 500);
          const denied = DENIAL_PHRASES.some((phrase) => window.includes(phrase));
          expect(
            denied,
            `${file} mentions ${JSON.stringify(needle)} outside an honest denial (near offset ${index})`
          ).toBe(true);
          index = lower.indexOf(needle, index + needle.length);
        }
      }
    }
  });

  it("the flat catalog is what marketing shows: $49 / $149 / $299, no per-seat price", () => {
    const pricing = read("src/app/(marketing)/pricing/page.tsx");
    expect(pricing).toContain("$49");
    expect(pricing).toContain("$149");
    expect(pricing).toContain("$299");
    const home = read("src/components/marketing/HomePricing.tsx");
    expect(home).toContain("$49");
    expect(home).toContain("$149");
    expect(home).toContain("$299");
  });
});
