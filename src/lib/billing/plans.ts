/**
 * Plan catalog — the single source of truth for SaaS plans.
 *
 * Names, prices and quota claims are taken from the app's existing plan
 * configuration: the dashboard billing page (Starter $49/mo, Growth
 * $149/mo, Agency $299/mo, Free $0) and `planLimits` in
 * src/lib/utils.ts (imported here, never duplicated).
 *
 * Pricing model (BILL-02, decided 2026-12-02): the flat catalog below
 * is the verified source of truth — it is the only model checkout
 * actually charges (quantity 1, see the checkout route). All marketing
 * surfaces are aligned to it. The per-seat model the marketing site
 * used to sell (a per-seat price, a 20-seat agency bundle and an avatar
 * add-on) is NOT a second truth and no longer appears anywhere.
 *
 * OPEN OWNER QUESTION (do not re-decide in code): which pricing model
 * is real — the flat catalog here, or the per-seat / agency-bundle /
 * avatar model — and what are the actual Stripe Price IDs and their
 * amounts (monthly and annual) in the live Stripe Dashboard? The
 * verbatim question is recorded in the Fix-Bill repair report. Until
 * the owner answers, the flat catalog stands and the annual amounts
 * below are the advertised -25% yearly model (annual total = 9
 * monthly payments), matching what checkout charges when the
 * STRIPE_PRICE_ID_*_ANNUAL variables are configured.
 *
 * There is NO free trial: the free tier is named "Free", with no
 * trial name, clock or end date (BILL-01).
 *
 * Stripe price IDs are NOT prices: they are pointers to prices created
 * in the Stripe Dashboard, supplied per-environment via env vars so the
 * amounts above stay display/config data, never a second billing truth.
 */

import { planLimits, type PlanLimit } from "@/lib/utils";
import type { PlanType } from "@/types";

export type BillingInterval = "monthly" | "annual";

export interface PlanDefinition {
  id: PlanType;
  name: string;
  tagline: string;
  /** Display price from the existing billing page. 0 = free tier. */
  monthlyPriceUsd: number;
  /**
   * Total charged once per year on annual billing: 9 monthly payments
   * (the advertised -25% yearly model). 0 = free tier.
   */
  annualTotalUsd: number;
  /**
   * Per-month equivalent on annual billing (annualTotalUsd / 12).
   * Used for MRR so an annual subscription contributes its monthly
   * equivalent, never the monthly price (BILL-04).
   */
  annualMonthlyEquivalentUsd: number;
  limits: PlanLimit;
  /**
   * Env var names holding the Stripe Price IDs for this plan.
   * Absent for plans that are never sold through Stripe (the free
   * tier): there is deliberately NO STRIPE_PRICE_ID_FREE* variable —
   * checkout rejects the free plan before any price lookup, so a
   * free "price" in Stripe would be dead configuration. (P9 B6: two
   * such phantom variables were referenced here while existing in
   * neither the config catalogue, .env.example nor the docs; the
   * parity test now scans code-referenced env names so this class
   * of drift fails the suite.)
   */
  stripePriceEnv?: { monthly: string; annual: string };
}

export const PLAN_CATALOG: Record<PlanType, PlanDefinition> = {
  free: {
    id: "free",
    name: "Free",
    tagline: "Start free — no card required",
    monthlyPriceUsd: 0,
    annualTotalUsd: 0,
    annualMonthlyEquivalentUsd: 0,
    limits: planLimits.free,
    // No stripePriceEnv: the free tier is never sold (see above).
  },
  starter: {
    id: "starter",
    name: "Starter",
    tagline: "For solo founders and early SDRs",
    monthlyPriceUsd: 49,
    annualTotalUsd: 441,
    annualMonthlyEquivalentUsd: 36.75,
    limits: planLimits.starter,
    stripePriceEnv: {
      monthly: "STRIPE_PRICE_ID_STARTER",
      annual: "STRIPE_PRICE_ID_STARTER_ANNUAL",
    },
  },
  growth: {
    id: "growth",
    name: "Growth",
    tagline: "For growing sales teams",
    monthlyPriceUsd: 149,
    annualTotalUsd: 1341,
    annualMonthlyEquivalentUsd: 111.75,
    limits: planLimits.growth,
    stripePriceEnv: {
      monthly: "STRIPE_PRICE_ID_GROWTH",
      annual: "STRIPE_PRICE_ID_GROWTH_ANNUAL",
    },
  },
  agency: {
    id: "agency",
    name: "Agency",
    tagline: "For agencies & large SDR pods",
    monthlyPriceUsd: 299,
    annualTotalUsd: 2691,
    annualMonthlyEquivalentUsd: 224.25,
    limits: planLimits.agency,
    stripePriceEnv: {
      monthly: "STRIPE_PRICE_ID_AGENCY",
      annual: "STRIPE_PRICE_ID_AGENCY_ANNUAL",
    },
  },
};

export const PLAN_IDS = Object.keys(PLAN_CATALOG) as PlanType[];

export function isPlanId(value: unknown): value is PlanType {
  return typeof value === "string" && value in PLAN_CATALOG;
}

/**
 * Monthly-equivalent revenue for a plan on a billing interval (BILL-04).
 * Monthly billing contributes the monthly price; annual billing
 * contributes the annual monthly-equivalent (annual total / 12),
 * never the monthly price. An unknown interval falls back to the
 * monthly price and is labelled as such by the caller.
 */
export function monthlyEquivalentUsd(
  plan: PlanType,
  interval: BillingInterval | "unknown"
): number {
  const def = PLAN_CATALOG[plan];
  if (!def) return 0;
  return interval === "annual" ? def.annualMonthlyEquivalentUsd : def.monthlyPriceUsd;
}

/** Amount actually charged per billing period, with its display label. */
export interface PlanPriceSummary {
  /** Amount charged each billing period (per month, or per year). */
  amountUsd: number;
  /** Monthly-equivalent revenue (for MRR). */
  monthlyEquivalentUsd: number;
  interval: BillingInterval | "unknown";
  /** Display label, e.g. "$49/mo" or "$1,341/yr ($111.75/mo)". */
  label: string;
}

function formatUsd(value: number): string {
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

export function priceSummaryForPlan(
  plan: PlanType,
  interval: BillingInterval | "unknown"
): PlanPriceSummary {
  const def = PLAN_CATALOG[plan];
  if (!def) {
    return { amountUsd: 0, monthlyEquivalentUsd: 0, interval, label: "$0/mo" };
  }
  if (interval === "annual") {
    return {
      amountUsd: def.annualTotalUsd,
      monthlyEquivalentUsd: def.annualMonthlyEquivalentUsd,
      interval,
      label: `$${def.annualTotalUsd.toLocaleString("en-US")}/yr (${formatUsd(def.annualMonthlyEquivalentUsd)}/mo)`,
    };
  }
  return {
    amountUsd: def.monthlyPriceUsd,
    monthlyEquivalentUsd: def.monthlyPriceUsd,
    interval,
    label: `${formatUsd(def.monthlyPriceUsd)}/mo`,
  };
}

/**
 * Reverse lookup: a stored Stripe Price ID -> plan + interval (BILL-05).
 * The caller supplies the configured price IDs (from
 * `getStripePriceId`, which already rejects placeholders); this
 * function itself is pure so it stays unit-testable without env.
 */
export function resolveBillingInterval(
  priceId: string | null | undefined,
  knownPriceIds: Partial<
    Record<PlanType, { monthly: string | null; annual: string | null }>
  >
): { plan: PlanType; interval: BillingInterval } | null {
  if (!priceId) return null;
  for (const plan of Object.keys(knownPriceIds) as PlanType[]) {
    const ids = knownPriceIds[plan];
    if (!ids) continue;
    if (ids.monthly && ids.monthly === priceId) return { plan, interval: "monthly" };
    if (ids.annual && ids.annual === priceId) return { plan, interval: "annual" };
  }
  return null;
}

/**
 * Whether a subscription row counts toward MRR (BILL-04).
 * Only `active` rows count, plus `trialing` rows that are actually
 * paid — i.e. a Stripe subscription id is attached AND the caller
 * verified a payment method/charge exists for it (`paidTrialing`).
 * An unpaid trial contributes $0: a trial that never paid is not
 * revenue. Every other status (past_due, canceled, incomplete, …)
 * contributes $0.
 */
export function subscriptionCountsTowardMrr(
  status: string,
  stripeLinked: boolean,
  paidTrialing: boolean
): boolean {
  if (!stripeLinked) return false;
  if (status === "active") return true;
  if (status === "trialing") return paidTrialing;
  return false;
}
