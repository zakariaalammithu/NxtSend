import Link from "next/link";
import { SectionGlow } from "@/components/marketing/SectionGlow";
import type { Metadata } from "next";
import {
  ArrowRight,
  Check,
  ShieldCheck,
  Headphones,
} from "lucide-react";

export const metadata: Metadata = {
  title: { absolute: "NxtSend Avatars – Rented LinkedIn profiles" },
  description:
    "Rented LinkedIn profiles (Avatars) are not something NxtSend offers today. See the plans that are available, or talk to our team.",
};

/* ──────────────────────────────────────────────────────────────────────── */
/* Avatars page (Fix-Bill, UI-03/BILL-02).                                 */
/*                                                                          */
/* There is no avatar rental or ordering flow anywhere in the product,     */
/* so this page no longer sells one: no avatar price, no "Get your          */
/* avatars" ordering CTA, no "What's included" product section, no         */
/* three-step ordering flow. It states plainly that rented profiles are    */
/* not something we offer today and points at the real plans and the team.  */
/* ──────────────────────────────────────────────────────────────────────── */

export default function AvatarsPage() {
  return (
    <div className="relative overflow-hidden bg-black-900">
      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* HERO — honest notice, no ordering claim */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden px-2.5 pt-24 sm:pt-28">

      <SectionGlow variant="emerald" />

      <div className="relative flex min-h-[480px] flex-col items-center overflow-hidden rounded-5xl px-4 pt-16 pb-16 md:px-6 xl:rounded-8xl">
          <div
            aria-hidden="true"
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(90% 60% at 50% 0%, rgba(124,58,237,0.35) 0%, transparent 60%), radial-gradient(60% 45% at 50% 110%, rgba(37,99,235,0.25) 0%, transparent 65%), linear-gradient(180deg, #0d0a1a 0%, #07070f 100%)",
            }}
          />
          <h1 className="relative z-10 mb-5 max-w-4xl bg-gradient-purple-horizontal bg-clip-text text-center text-48 font-semibold text-transparent md:text-54 2xl:text-64">
            Rented LinkedIn profiles are not available
          </h1>
          <p className="relative z-10 mb-6 max-w-2xl text-center text-17 leading-relaxed text-white/70">
            Avatar rentals are not something we offer today — there is no
            avatar rental or ordering flow in NxtSend. You can run
            outreach from the LinkedIn profiles you connect yourself, on
            any plan.
          </p>
          <div className="relative z-10 flex flex-col justify-center gap-3 sm:flex-row">
            <Link
              href="/pricing"
              className="group flex h-12 items-center justify-center gap-2 rounded-full bg-gradient-brand px-8 text-16 font-semibold text-white shadow-glow-purple transition-all duration-300 hover:shadow-glow-orange hover:scale-105"
            >
              <span>See available plans</span>
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </Link>
            <Link
              href="/demo"
              className="flex h-12 items-center justify-center rounded-full bg-black-900 px-8 text-16 font-semibold whitespace-nowrap text-white transition-colors hover:bg-black-600"
            >
              Talk to our team
            </Link>
          </div>
        </div>
      </section>

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* FINAL CTA */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden border-t border-black-700/80 bg-gradient-hero py-24">
      <SectionGlow variant="teal" />
      <div className="pointer-events-none absolute inset-0 bg-radial-glow opacity-30" />
        <div className="section-container relative z-10 text-center">
          <div className="mx-auto max-w-3xl rounded-3xl border border-purple-500/30 bg-black-800/80 p-8 shadow-glow-purple/20 backdrop-blur-2xl sm:p-14">
            <h2 className="text-36 font-extrabold tracking-tight text-white sm:text-48">
              Start with the plans that exist today
            </h2>
            <p className="mt-4 text-17 text-black-300 sm:text-20">
              Free $0, Starter $49, Growth $149 or Agency $299 a month —
              with yearly billing at 25% off.
            </p>
            <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
              <Link
                href="/pricing"
                className="group flex h-13 w-full items-center justify-center gap-2 rounded-full bg-gradient-brand px-9 text-16 font-semibold text-white shadow-glow-purple transition-all duration-300 hover:shadow-glow-orange hover:scale-105 sm:w-auto"
              >
                <span>See pricing</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
              </Link>
            </div>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-6 text-12 text-black-400">
              <span className="flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-green-400" /> No card
                needed to start
              </span>
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-green-400" />{" "}
                Free plan included
              </span>
              <span className="flex items-center gap-1.5">
                <Headphones className="h-3.5 w-3.5 text-green-400" /> Help
                from a real team
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
