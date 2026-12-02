"use client";

import Link from "next/link";
import { Check, Zap, Briefcase, Gem, Sprout } from "lucide-react";
import { AuroraBg, type AuroraVariant } from "./AuroraBg";
import {
  PLAN_PRICES,
  formatAnnualTotal,
  formatPrice,
  priceFor,
  type PlanPrices,
} from "@/lib/marketing-prices";
import { planLimits } from "@/lib/utils";
import type { PlanType } from "@/types";
import { useBilling } from "./BillingContext";
import { BillingToggle } from "./BillingToggle";

/**
 * Pricing page plan cards.
 *
 * Flat-catalog cards (BILL-02): Free $0, Starter $49/mo, Growth
 * $149/mo, Agency $299/mo — the only model checkout actually charges.
 * No per-seat prices, no avatar product, no extra-seat price.
 *
 * Prices come from the shared model in src/lib/marketing-prices.ts,
 * which derives from the single source of truth in
 * src/lib/billing/plans.ts. The Monthly / Yearly toggle ("up to -25%")
 * switches every figure on the page: billing state lives in the
 * page-level BillingProvider, so this main toggle and the comparison
 * table header all flip together. Yearly mode shows the exact
 * monthly-equivalent figure plus a "billed annually" caption with the
 * annual total.
 *
 * Feature bullets are the plans' real quotas from `planLimits` —
 * leads, campaigns, connected accounts and emails per month — never
 * invented capabilities.
 */

interface PlanCard {
  plan: PlanType;
  prices: PlanPrices;
  icon: typeof Zap;
  aurora: AuroraVariant;
  tagline: string;
  cta: { href: string; label: string };
}

const PLAN_CARDS: PlanCard[] = [
  {
    plan: "free",
    prices: PLAN_PRICES.free,
    icon: Sprout,
    aurora: "seat",
    tagline: "Start with the core platform, free.",
    cta: { href: "/signup", label: "Get started free" },
  },
  {
    plan: "starter",
    prices: PLAN_PRICES.starter,
    icon: Zap,
    aurora: "avatar",
    tagline: "For solo founders and early SDRs",
    cta: { href: "/signup", label: "Get started" },
  },
  {
    plan: "growth",
    prices: PLAN_PRICES.growth,
    icon: Gem,
    aurora: "agency",
    tagline: "For growing sales teams",
    cta: { href: "/signup", label: "Get started" },
  },
  {
    plan: "agency",
    prices: PLAN_PRICES.agency,
    icon: Briefcase,
    aurora: "seat",
    tagline: "For agencies & large SDR pods",
    cta: { href: "/demo", label: "Request a call" },
  },
];

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

export function PricingCards() {
  const { billing, setBilling } = useBilling();
  const yearly = billing === "yearly";

  return (
    <div>
      {/* Billing cycle toggle */}
      <div className="flex justify-center">
        <BillingToggle billing={billing} onChange={setBilling} />
      </div>

      <div className="mx-auto mt-14 grid max-w-5xl grid-cols-1 gap-6 lg:grid-cols-2">
        {PLAN_CARDS.map((card) => {
          const limits = planLimits[card.plan];
          const name =
            card.plan === "free"
              ? "Free"
              : card.plan.charAt(0).toUpperCase() + card.plan.slice(1);
          const Icon = card.icon;
          return (
            <div
              key={card.plan}
              className="relative overflow-hidden rounded-[2rem] shadow-2xl ring-1 ring-white/10"
            >
              <AuroraBg variant={card.aurora} />
              <div className="relative flex h-full flex-col p-8">
                <div className="flex items-center gap-2 text-white">
                  <Icon className="h-5 w-5" />
                  <h3 className="text-17 font-semibold">{name}</h3>
                </div>
                <p className="mt-3 max-w-[260px] text-14 leading-relaxed text-white/70">
                  {card.tagline}
                </p>
                <div className="mt-7 flex flex-wrap items-end gap-x-2.5 gap-y-2">
                  <span className="text-36 font-semibold leading-none text-white sm:text-54">
                    {formatPrice(priceFor(card.prices, billing))}
                  </span>
                  <span className="pb-1 text-15 text-white/60">/mo</span>
                </div>
                {yearly && card.prices.yearlyTotal > 0 && (
                  <p className="mt-3 text-13 text-white/60">
                    Billed annually — {formatAnnualTotal(card.prices.yearlyTotal)}
                    /year
                  </p>
                )}
                {yearly && card.prices.yearlyTotal === 0 && (
                  <p className="mt-3 text-13 text-white/60">
                    Free — no card required
                  </p>
                )}

                <Link
                  href={card.cta.href}
                  className="mt-8 flex h-12 w-full items-center justify-center rounded-full border border-white/15 bg-white/10 text-15 font-semibold text-white backdrop-blur-md transition-all duration-200 hover:bg-white/20"
                >
                  {card.cta.label}
                </Link>

                <div className="mt-9">
                  <div className="text-15 font-bold text-white">
                    What {name} includes
                  </div>
                  <ul className="mt-4 space-y-3">
                    {[
                      `${formatCount(limits.leads)} leads`,
                      `${formatCount(limits.campaigns)} campaigns`,
                      `${formatCount(limits.accounts)} connected account${limits.accounts === 1 ? "" : "s"}`,
                      `${formatCount(limits.emailsPerMonth)} emails a month`,
                    ].map((feat) => (
                      <li
                        key={feat}
                        className="flex items-start gap-2.5 text-14 text-white/85"
                      >
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-white" />
                        <span>{feat}</span>
                      </li>
                    ))}
                    <li className="flex items-start gap-2.5 text-14 text-white/85">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-white" />
                      <span>Every reply in the email inbox</span>
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
