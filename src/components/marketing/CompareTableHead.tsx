"use client";

import Link from "next/link";
import {
  PLAN_PRICES,
  formatPrice,
  priceFor,
  type BillingCycle,
  type PlanPrices,
} from "@/lib/marketing-prices";
import { useBilling } from "./BillingContext";

/**
 * Pricing comparison table header (client component).
 *
 * Flat-catalog columns (BILL-02): Free, Starter, Growth, Agency — the
 * plans checkout actually sells. No avatar column and no "Rent an
 * avatar" CTA (UI-03/UI-04: there is no avatar rental flow); the
 * agency CTA is "Request a call" (UI-05).
 *
 * The "Choose how you pay" control is a real toggle wired to the
 * page-level BillingProvider — the same state the plan cards use — so
 * flipping it here (or on the card toggle) updates the four plan
 * price lines in this header and every card figure together. Yearly
 * lines show the monthly-equivalent figure from
 * src/lib/marketing-prices.ts plus a "billed annually" note. Monthly
 * lines render exactly the long-standing strings.
 */

const TOGGLE_ACTIVE =
  "rounded-full bg-gradient-brand px-4 py-1.5 text-13 font-semibold text-white";
const TOGGLE_INACTIVE =
  "rounded-full px-4 py-1.5 text-13 font-medium text-black-300";

function priceLine(
  plan: PlanPrices,
  billing: BillingCycle,
  format: (figure: string) => string,
): string {
  const base = format(formatPrice(priceFor(plan, billing)));
  return billing === "yearly" ? `${base}, billed annually` : base;
}

interface PlanColumn {
  name: string;
  prices: PlanPrices;
  priceSuffix: (figure: string) => string;
  cta: { href: string; label: string };
}

const PLAN_COLUMNS: PlanColumn[] = [
  {
    name: "Free",
    prices: PLAN_PRICES.free,
    priceSuffix: (f) => `${f} / month`,
    cta: { href: "/signup", label: "Get started" },
  },
  {
    name: "Starter",
    prices: PLAN_PRICES.starter,
    priceSuffix: (f) => `${f} / month`,
    cta: { href: "/signup", label: "Get started" },
  },
  {
    name: "Growth",
    prices: PLAN_PRICES.growth,
    priceSuffix: (f) => `${f} / month`,
    cta: { href: "/signup", label: "Get started" },
  },
  {
    name: "Agency",
    prices: PLAN_PRICES.agency,
    priceSuffix: (f) => `${f} / month`,
    cta: { href: "/demo", label: "Request a call" },
  },
];

export function CompareTableHead() {
  const { billing, setBilling } = useBilling();

  return (
    <thead>
      <tr className="border-b border-black-700 bg-black-900/80 align-top text-white">
        <th className="w-2/5 p-5 sm:p-6">
          <p className="text-14 font-medium text-black-400">
            Choose how you pay
          </p>
          <div className="mt-4 inline-flex items-center gap-1 rounded-full border border-black-600 bg-black-800 p-1">
            <button
              type="button"
              onClick={() => setBilling("monthly")}
              aria-pressed={billing === "monthly"}
              className={
                billing === "monthly" ? TOGGLE_ACTIVE : TOGGLE_INACTIVE
              }
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setBilling("yearly")}
              aria-pressed={billing === "yearly"}
              className={
                billing === "yearly" ? TOGGLE_ACTIVE : TOGGLE_INACTIVE
              }
            >
              Yearly <span className="text-green-400">up to -25%</span>
            </button>
          </div>
        </th>
        {PLAN_COLUMNS.map((column) => (
          <th key={column.name} className="w-[15%] p-5 sm:p-6">
            <div className="text-18 font-semibold">{column.name}</div>
            <p className="mt-1 text-13 font-medium text-black-400">
              {priceLine(column.prices, billing, column.priceSuffix)}
            </p>
            <Link
              href={column.cta.href}
              className="mt-4 inline-flex h-9 items-center justify-center rounded-full border border-black-600 bg-black-700 px-4 text-13 font-semibold text-white transition-colors hover:bg-black-600"
            >
              {column.cta.label}
            </Link>
          </th>
        ))}
      </tr>
    </thead>
  );
}
