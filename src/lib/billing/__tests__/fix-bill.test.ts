/**
 * Fix-Bill tests (BILL-01, BILL-02, BILL-04..BILL-08, UI-03..UI-08,
 * UI-14..UI-17): flat-catalog pricing, no trial, MRR/amount resolution
 * from the stored Stripe Price ID, webhook multi-item + idempotency
 * race. The marketing-copy grep guard lives in
 * ./marketing-truth-guard.test.ts.
 */
import { describe, it, expect, afterEach } from "vitest";
import Stripe from "stripe";
import {
  PLAN_CATALOG,
  monthlyEquivalentUsd,
  priceSummaryForPlan,
  resolveBillingInterval,
  subscriptionCountsTowardMrr,
} from "../plans";
import * as marketingPrices from "@/lib/marketing-prices";
import { PLAN_PRICES } from "@/lib/marketing-prices";
import {
  handleStripeWebhook,
  isUniqueViolation,
  splitSubscriptionItems,
  type BillingStore,
  type SubscriptionUpsert,
} from "../webhook";
import { planForStripePriceId } from "../state";
import { resolveSubscriptionBilling } from "@/lib/admin/platform-server";

// ── BILL-01 / BILL-02: flat catalog, no trial ─────────────────────────────

describe("Fix-Bill plan catalog", () => {
  it("names the free tier Free with no trial tagline (BILL-01/UI-07)", () => {
    expect(PLAN_CATALOG.free.name).toBe("Free");
    expect(PLAN_CATALOG.free.tagline).not.toMatch(/trial/i);
    expect(PLAN_CATALOG.free.monthlyPriceUsd).toBe(0);
  });

  it("keeps the flat catalog: Free $0 / Starter $49 / Growth $149 / Agency $299 (BILL-02)", () => {
    expect(PLAN_CATALOG.starter.monthlyPriceUsd).toBe(49);
    expect(PLAN_CATALOG.growth.monthlyPriceUsd).toBe(149);
    expect(PLAN_CATALOG.agency.monthlyPriceUsd).toBe(299);
  });

  it("carries annual totals at the advertised -25% (9 monthly payments)", () => {
    expect(PLAN_CATALOG.starter.annualTotalUsd).toBe(441);
    expect(PLAN_CATALOG.growth.annualTotalUsd).toBe(1341);
    expect(PLAN_CATALOG.agency.annualTotalUsd).toBe(2691);
    expect(PLAN_CATALOG.starter.annualMonthlyEquivalentUsd).toBe(36.75);
    expect(PLAN_CATALOG.growth.annualMonthlyEquivalentUsd).toBe(111.75);
    expect(PLAN_CATALOG.agency.annualMonthlyEquivalentUsd).toBe(224.25);
  });

  it("monthlyEquivalentUsd: annual contributes the monthly equivalent, never the monthly price (BILL-04)", () => {
    expect(monthlyEquivalentUsd("growth", "monthly")).toBe(149);
    expect(monthlyEquivalentUsd("growth", "annual")).toBe(111.75);
    expect(monthlyEquivalentUsd("agency", "annual")).toBe(224.25);
    expect(monthlyEquivalentUsd("free", "annual")).toBe(0);
  });

  it("priceSummaryForPlan labels monthly and annual amounts distinctly (BILL-05)", () => {
    expect(priceSummaryForPlan("starter", "monthly")).toMatchObject({
      amountUsd: 49,
      monthlyEquivalentUsd: 49,
      label: "$49/mo",
    });
    expect(priceSummaryForPlan("growth", "annual")).toMatchObject({
      amountUsd: 1341,
      monthlyEquivalentUsd: 111.75,
      label: "$1,341/yr ($111.75/mo)",
    });
  });

  it("resolveBillingInterval maps a stored price id back to plan + interval", () => {
    const known = {
      starter: { monthly: "price_starter_m", annual: "price_starter_y" },
      growth: { monthly: "price_growth_m", annual: "price_growth_y" },
      agency: { monthly: null, annual: null },
      free: { monthly: null, annual: null },
    };
    expect(resolveBillingInterval("price_growth_y", known)).toEqual({
      plan: "growth",
      interval: "annual",
    });
    expect(resolveBillingInterval("price_starter_m", known)).toEqual({
      plan: "starter",
      interval: "monthly",
    });
    expect(resolveBillingInterval("price_unknown", known)).toBeNull();
    expect(resolveBillingInterval(null, known)).toBeNull();
  });

  it("subscriptionCountsTowardMrr: only active + paid trialing count (BILL-04)", () => {
    expect(subscriptionCountsTowardMrr("active", true, false)).toBe(true);
    // Unpaid trialing contributes $0 even when Stripe-linked.
    expect(subscriptionCountsTowardMrr("trialing", true, false)).toBe(false);
    expect(subscriptionCountsTowardMrr("trialing", true, true)).toBe(true);
    // Trialing with no Stripe subscription id is never paid-entitling.
    expect(subscriptionCountsTowardMrr("trialing", false, true)).toBe(false);
    expect(subscriptionCountsTowardMrr("active", false, false)).toBe(false);
    expect(subscriptionCountsTowardMrr("past_due", true, false)).toBe(false);
    expect(subscriptionCountsTowardMrr("canceled", true, false)).toBe(false);
    expect(subscriptionCountsTowardMrr("incomplete", true, false)).toBe(false);
  });
});

describe("Fix-Bill marketing prices", () => {
  it("aligns to the flat catalog (BILL-02)", () => {
    expect(PLAN_PRICES.free.monthly).toBe(0);
    expect(PLAN_PRICES.starter.monthly).toBe(49);
    expect(PLAN_PRICES.growth.monthly).toBe(149);
    expect(PLAN_PRICES.agency.monthly).toBe(299);
    expect(PLAN_PRICES.starter.yearlyTotal).toBe(441);
    expect(PLAN_PRICES.growth.yearlyTotal).toBe(1341);
    expect(PLAN_PRICES.agency.yearlyTotal).toBe(2691);
  });

  it("exports no per-seat / avatar price model", () => {
    const exported = Object.keys(marketingPrices);
    expect(exported).not.toContain("SEAT_PRICES");
    expect(exported).not.toContain("AGENCY_PRICES");
    expect(exported).not.toContain("AVATAR_PRICES");
    expect(exported).not.toContain("AGENCY_EXTRA_SEAT_PRICES");
  });
});

// ── BILL-05: interval + amount from the stored Stripe Price ID ────────────

describe("resolveSubscriptionBilling", () => {
  const OLD_ENV = { ...process.env };
  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  it("falls back to the monthly price when no price id is stored", () => {
    const billing = resolveSubscriptionBilling("growth", null);
    expect(billing).toEqual({
      billing_interval: "unknown",
      monthly_equivalent_usd: 149,
      amount_label: "$149/mo",
    });
  });

  it("resolves an annual price id to the annual amount + monthly equivalent", () => {
    process.env.STRIPE_PRICE_ID_GROWTH_ANNUAL = "price_growth_y";
    process.env.STRIPE_PRICE_ID_GROWTH = "price_growth_m";
    const billing = resolveSubscriptionBilling("growth", "price_growth_y");
    expect(billing.billing_interval).toBe("annual");
    expect(billing.monthly_equivalent_usd).toBe(111.75);
    expect(billing.amount_label).toBe("$1,341/yr ($111.75/mo)");
  });

  it("resolves a monthly price id to the monthly amount", () => {
    process.env.STRIPE_PRICE_ID_STARTER = "price_starter_m";
    const billing = resolveSubscriptionBilling("starter", "price_starter_m");
    expect(billing).toEqual({
      billing_interval: "monthly",
      monthly_equivalent_usd: 49,
      amount_label: "$49/mo",
    });
  });

  it("falls back to monthly when the stored price id matches nothing configured", () => {
    const billing = resolveSubscriptionBilling("agency", "price_unknown");
    expect(billing.billing_interval).toBe("unknown");
    expect(billing.monthly_equivalent_usd).toBe(299);
    expect(billing.amount_label).toBe("$299/mo");
  });
});

// ── BILL-07 / BILL-08: webhook multi-item + idempotency race ─────────────

const WEBHOOK_SECRET = "whsec_test_secret_for_unit_tests";
const PRICE_ENV = { STRIPE_PRICE_ID_STARTER: "price_starter_m" };

class FakeBillingStore implements BillingStore {
  events = new Map<string, unknown>();
  upserts: SubscriptionUpsert[] = [];
  statusByCustomer = new Map<string, string>();
  failures: Array<{ eventId: string; eventType: string; errorSummary: string; resolved: boolean }> = [];
  /** When set, recordEvent throws this error instead of recording. */
  recordEventError: unknown = null;
  async hasEvent(id: string) {
    return this.events.has(id);
  }
  async recordEvent(id: string) {
    if (this.recordEventError) throw this.recordEventError;
    this.events.set(id, true);
  }
  async deleteEvent(id: string) {
    this.events.delete(id);
  }
  async getWorkspaceIdByCustomerId(customerId: string) {
    return customerId === "cus_123" ? "ws_1" : null;
  }
  async upsertSubscription(row: SubscriptionUpsert) {
    this.upserts.push(row);
  }
  async setSubscriptionStatusByCustomer(customerId: string, status: string) {
    this.statusByCustomer.set(customerId, status);
  }
  async recordWebhookFailure(eventId: string, eventType: string, errorSummary: string) {
    this.failures.push({ eventId, eventType, errorSummary, resolved: false });
  }
  async markWebhookFailuresResolved(eventId: string) {
    for (const failure of this.failures) {
      if (failure.eventId === eventId) failure.resolved = true;
    }
  }
}

function multiItemSubscription(): Stripe.Subscription {
  return {
    id: "sub_multi",
    customer: "cus_123",
    status: "active",
    items: {
      data: [
        { price: { id: "price_starter_m" }, current_period_end: 1_900_000_000 },
        { price: { id: "price_addon_unknown" }, current_period_end: 1_900_000_000 },
      ],
    },
  } as unknown as Stripe.Subscription;
}

describe("Fix-Bill webhook multi-item subscriptions (BILL-07)", () => {
  it("splitSubscriptionItems separates the primary item from the rest", () => {
    const { primaryPriceId, extraPriceIds } = splitSubscriptionItems(multiItemSubscription());
    expect(primaryPriceId).toBe("price_starter_m");
    expect(extraPriceIds).toEqual(["price_addon_unknown"]);
  });

  it("maps the primary item and flags the rest instead of silently dropping them", async () => {
    const stripe = new Stripe("sk_test_dummy_key_for_offline_verification");
    const payload = JSON.stringify({
      id: "evt_multi_1",
      object: "event",
      type: "customer.subscription.updated",
      data: { object: multiItemSubscription() },
    });
    const store = new FakeBillingStore();
    const result = await handleStripeWebhook({
      rawBody: payload,
      signature: stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }),
      deps: {
        stripe,
        webhookSecret: WEBHOOK_SECRET,
        store,
        priceToPlan: (id: string) => planForStripePriceId(id, PRICE_ENV),
        retrieveSubscription: async () => multiItemSubscription(),
      },
    });
    expect(result.status).toBe(200);
    // Distinct action flags the unmapped item; the upsert maps primary only.
    expect(result.body.action).toBe("subscription_upserted_multi_item");
    expect(store.upserts).toHaveLength(1);
    expect(store.upserts[0]).toMatchObject({
      workspaceId: "ws_1",
      plan: "starter",
      stripePriceId: "price_starter_m",
    });
  });
});

describe("Fix-Bill webhook idempotency race (BILL-08)", () => {
  it("isUniqueViolation recognises Postgres 23505 and duplicate-key messages", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(
      isUniqueViolation(new Error('duplicate key value violates unique constraint "billing_events_event_id_key"'))
    ).toBe(true);
    expect(isUniqueViolation(new Error("connection refused"))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });

  it("a concurrent redelivery that hits the unique constraint returns duplicate 200, no 500, no double-apply", async () => {
    const stripe = new Stripe("sk_test_dummy_key_for_offline_verification");
    const payload = JSON.stringify({
      id: "evt_race_1",
      object: "event",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_123",
          object: "charge",
          customer: "cus_123",
          amount: 4900,
          amount_refunded: 4900,
          currency: "usd",
          status: "succeeded",
          refunded: true,
        },
      },
    });
    const store = new FakeBillingStore();
    // Simulate the race: hasEvent() saw nothing (concurrent delivery),
    // but recordEvent() hits the UNIQUE constraint — the other delivery
    // recorded first.
    store.recordEventError = Object.assign(
      new Error('duplicate key value violates unique constraint "billing_events_event_id_key"'),
      { code: "23505" }
    );
    const result = await handleStripeWebhook({
      rawBody: payload,
      signature: stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }),
      deps: {
        stripe,
        webhookSecret: WEBHOOK_SECRET,
        store,
        priceToPlan: (id: string) => planForStripePriceId(id, PRICE_ENV),
        retrieveSubscription: async () => multiItemSubscription(),
      },
    });
    expect(result.status).toBe(200);
    expect(result.body.duplicate).toBe(true);
    expect(store.upserts).toHaveLength(0);
  });

  it("a non-unique recordEvent failure still surfaces (re-thrown, not swallowed as duplicate)", async () => {
    const stripe = new Stripe("sk_test_dummy_key_for_offline_verification");
    const payload = JSON.stringify({
      id: "evt_race_2",
      object: "event",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_124",
          object: "charge",
          customer: "cus_123",
          amount: 100,
          amount_refunded: 100,
          currency: "usd",
          status: "succeeded",
          refunded: true,
        },
      },
    });
    const store = new FakeBillingStore();
    store.recordEventError = new Error("database connection lost");
    await expect(
      handleStripeWebhook({
        rawBody: payload,
        signature: stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }),
        deps: {
          stripe,
          webhookSecret: WEBHOOK_SECRET,
          store,
          priceToPlan: (id: string) => planForStripePriceId(id, PRICE_ENV),
          retrieveSubscription: async () => multiItemSubscription(),
        },
      })
    ).rejects.toThrow("database connection lost");
  });
});
