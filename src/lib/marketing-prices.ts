/**
 * Shared price model for the marketing surfaces (homepage pricing
 * section, /pricing cards + comparison-table header, /agency pricing
 * card).
 *
 * The model is the in-app FLAT catalog (BILL-02, decided 2026-12-02):
 * Free $0, Starter $49/mo, Growth $149/mo, Agency $299/mo — the only
 * model checkout actually charges (quantity 1). The per-seat model
 * this file used to carry (a per-seat price, a 20-seat agency bundle
 * and an avatar add-on) is removed, not reconciled: there is no
 * per-seat price, no avatar product and no extra-seat price anywhere
 * in marketing.
 *
 * Yearly billing applies the discount the site already advertises on
 * every toggle badge ("up to -25%"): the annual total is exactly 9
 * monthly payments (12 × 0.75), and the monthly-equivalent is that
 * total divided by 12. All values are exact — nothing is rounded in
 * the model; formatting helpers decide how a figure is displayed.
 *
 * OPEN OWNER QUESTION (do not re-decide in code): which pricing model
 * is real — the flat catalog here, or the per-seat / agency-bundle /
 * avatar model — and what are the actual Stripe Price IDs and their
 * amounts (monthly and annual) in the live Stripe Dashboard? The
 * verbatim question is recorded in the Fix-Bill repair report.
 */

import { PLAN_CATALOG, type BillingInterval } from "./billing/plans";
import type { PlanType } from "@/types";

export type BillingCycle = "monthly" | "yearly";

export interface PlanPrices {
  /** Price per month when billed monthly. */
  monthly: number;
  /** Per-month equivalent when billed yearly (yearlyTotal / 12). */
  yearlyMonthlyEq: number;
  /** Total charged once per year on yearly billing. */
  yearlyTotal: number;
  /** Saving over 12 monthly payments (monthly × 12 − yearlyTotal). */
  savePerYear: number;
}

/**
 * Flat-catalog prices per plan, derived from the single source of
 * truth in `src/lib/billing/plans.ts` — never a second set of figures.
 */
export const PLAN_PRICES: Record<PlanType, PlanPrices> = {
  free: {
    monthly: 0,
    yearlyMonthlyEq: 0,
    yearlyTotal: 0,
    savePerYear: 0,
  },
  starter: {
    monthly: PLAN_CATALOG.starter.monthlyPriceUsd,
    yearlyMonthlyEq: PLAN_CATALOG.starter.annualMonthlyEquivalentUsd,
    yearlyTotal: PLAN_CATALOG.starter.annualTotalUsd,
    savePerYear:
      PLAN_CATALOG.starter.monthlyPriceUsd * 12 - PLAN_CATALOG.starter.annualTotalUsd,
  },
  growth: {
    monthly: PLAN_CATALOG.growth.monthlyPriceUsd,
    yearlyMonthlyEq: PLAN_CATALOG.growth.annualMonthlyEquivalentUsd,
    yearlyTotal: PLAN_CATALOG.growth.annualTotalUsd,
    savePerYear:
      PLAN_CATALOG.growth.monthlyPriceUsd * 12 - PLAN_CATALOG.growth.annualTotalUsd,
  },
  agency: {
    monthly: PLAN_CATALOG.agency.monthlyPriceUsd,
    yearlyMonthlyEq: PLAN_CATALOG.agency.annualMonthlyEquivalentUsd,
    yearlyTotal: PLAN_CATALOG.agency.annualTotalUsd,
    savePerYear:
      PLAN_CATALOG.agency.monthlyPriceUsd * 12 - PLAN_CATALOG.agency.annualTotalUsd,
  },
};

/** The per-month figure to display for a plan in a given cycle. */
export function priceFor(plan: PlanPrices, billing: BillingCycle): number {
  return billing === "yearly" ? plan.yearlyMonthlyEq : plan.monthly;
}

/**
 * Format a headline price figure: whole dollars without decimals
 * ("$49", "$15"), exact cents when the figure has them ("$36.75").
 */
export function formatPrice(value: number): string {
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

/** Format an annual total with a thousands separator ("$4,491"). */
export function formatAnnualTotal(value: number): string {
  return `$${value.toLocaleString("en-US")}`;
}

/** BillingInterval ("annual") vs BillingCycle ("yearly") bridge. */
export function cycleToInterval(billing: BillingCycle): BillingInterval {
  return billing === "yearly" ? "annual" : "monthly";
}
