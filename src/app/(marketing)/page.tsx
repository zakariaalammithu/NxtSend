import Link from "next/link";
import { SectionGlow } from "@/components/marketing/SectionGlow";
import type { Metadata } from "next";
import {
  ArrowRight,
  Check,
  ShieldCheck,
  Headphones,
} from "lucide-react";
import { HomeFaq } from "@/components/marketing/HomeFaq";
import { HomePricing } from "@/components/marketing/HomePricing";
import { TrustedBy } from "@/components/marketing/TrustedBy";
import { BentoFeatures } from "@/components/marketing/BentoFeatures";
import { LiveView } from "@/components/marketing/LiveView";
import { HomeIntegrations } from "@/components/marketing/HomeIntegrations";

export const metadata: Metadata = {
  title: { absolute: "NxtSend — Reach more of the right people on LinkedIn" },
  description:
    "Run LinkedIn outreach from one workspace with NxtSend — multi-profile campaigns, AI-personalised messages and an email inbox for every reply.",
};

/* ── How it works (original section — replaces the removed testimonial wall) ── */
const howItWorksSteps = [
  {
    step: "Step 1",
    title: "Build your lead list",
    text: "Import a CSV, then save the people you want to reach into a campaign list.",
  },
  {
    step: "Step 2",
    title: "Write the sequence",
    text: "Put connection requests, follow-up messages and gentle bumps into one flow, with natural pauses between each step.",
  },
  {
    step: "Step 3",
    title: "Personalise with AI",
    text: "Let AI tailor opening lines to each prospect’s profile, then review and edit every message before anything goes out.",
  },
  {
    step: "Step 4",
    title: "Send from multiple profiles",
    text: "Run the campaign from your own accounts, with per-account daily limits respected.",
  },
  {
    step: "Step 5",
    title: "Reply from one inbox",
    text: "Every answer, whichever profile it arrived on, lands in the email inbox, ready for you or a teammate to pick up.",
  },
  {
    step: "Step 6",
    title: "Learn from the results",
    text: "Follow acceptance and reply rates per campaign and per profile, adjust the sequence, and send the next round with better information.",
  },
];

/* ── FAQ (section 7) ─────────────────────────────────────────────────────── */
const faqs = [
  {
    question: "Can I rent LinkedIn outreach profiles directly through NxtSend?",
    answer:
      "Not today — rented LinkedIn profiles are not something we offer. There is no avatar rental or ordering flow in NxtSend.",
  },
  {
    question:
      "I’m not interested in renting profiles, can I just add my own profiles?",
    answer:
      "Of course. NxtSend works as a complete LinkedIn outreach workspace with your own profiles connected.",
  },
  {
    question: "Is there a free trial?",
    answer:
      "No — there is no free trial. You can start on the Free plan instead: it costs nothing and needs no card.",
  },
  {
    question: "Can I try NxtSend for free?",
    answer:
      "Yes — the Free plan is free, with no card required. Upgrade to a paid plan whenever you need higher limits.",
  },
  {
    question: "Can I message 1st connections?",
    answer:
      "Yes. Campaigns can speak to people already in your network, and you can narrow that audience with filters and list criteria before anything is sent.",
  },
  {
    question: "Do I need to share the LinkedIn password for my account?",
    answer:
      "No. Connecting an account follows a guided sign-in flow inside NxtSend, and you never hand your LinkedIn password to our team.",
  },
  {
    question: "Do you support Sales Navigator?",
    answer:
      "Not today — Sales Navigator searches are not something we offer. Audiences come from your own lead lists, imported as a CSV.",
  },
  {
    question: "What branding options are available with NxtSend?",
    answer:
      "NxtSend is not a fully white-labelled product today. Agencies can brand parts of the experience, including the account connection flow and client reporting, and fuller white-labelling is on our roadmap.",
  },
  {
    question: "Do you provide proxies, or do I have to bring my own?",
    answer:
      "Neither — proxies are not something we offer today, and there is no region-matched IP routing in the product.",
  },
];

export default function MarketingHomePage() {
  return (
    <div className="relative overflow-hidden bg-black-900">
      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* HERO */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative flex flex-col justify-center bg-gradient-hero pt-12 pb-20 lg:pt-20 lg:pb-24">
        {/* Same SectionGlow treatment as the rest of the site (emerald =
            the screenshot hero's teal-green top light + faint grid).
            overflow-hidden is deliberately NOT added here: the hero's
            existing -top-40 / -right-40 blurs are meant to bleed out. */}
        <SectionGlow variant="emerald" />
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.15]"
          style={{
            backgroundImage:
              "radial-gradient(rgba(255, 255, 255, 0.25) 1px, transparent 1px)",
            backgroundSize: "28px 28px",
          }}
        />
        <div className="pointer-events-none absolute -top-40 left-1/2 h-[500px] w-[800px] -translate-x-1/2 rounded-full bg-purple-600/20 blur-[130px]" />
        <div className="pointer-events-none absolute top-1/3 -right-40 h-[350px] w-[350px] rounded-full bg-orange-600/15 blur-[120px]" />

        <div className="section-container relative z-10 flex flex-col items-center text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-purple-500/30 bg-purple-900/40 px-4 py-1.5 text-13 font-semibold text-purple-200 backdrop-blur-md">
            <span className="flex h-2 w-2 rounded-full bg-purple-400 animate-pulse" />
            <span>Built for agencies, sales teams and founders</span>
          </div>

          <h1 className="mt-8 max-w-4xl text-44 sm:text-54 lg:text-72 font-extrabold tracking-tight text-white leading-[1.08]">
            <span className="text-gradient-brand">Reach more</span> of the right
            people on LinkedIn
          </h1>

          <p className="mt-6 max-w-2xl text-17 sm:text-20 leading-relaxed text-black-300">
            NxtSend brings campaigns, personalised messaging
            and every reply into one workspace, so your team can run LinkedIn
            outreach without juggling separate tools.
          </p>

          <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-4 w-full sm:w-auto">
            <Link
              href="/signup"
              className="group relative flex h-13 w-full sm:w-auto items-center justify-center gap-2 rounded-full bg-gradient-brand px-8 text-16 font-semibold text-white shadow-glow-purple transition-all duration-300 hover:shadow-glow-orange hover:scale-105 active:scale-95"
            >
              <span>Begin your first campaign</span>
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </Link>
          </div>

          <div className="mt-10 flex flex-wrap items-center justify-center gap-2 sm:gap-4 text-13 text-black-400">
            <div className="flex items-center gap-1.5 rounded-full border border-black-700/80 bg-black-800/60 px-3.5 py-1.5 backdrop-blur-sm">
              <Check className="h-3.5 w-3.5 text-purple-400" />
              <span>Free plan included</span>
            </div>
            <div className="flex items-center gap-1.5 rounded-full border border-black-700/80 bg-black-800/60 px-3.5 py-1.5 backdrop-blur-sm">
              <Check className="h-3.5 w-3.5 text-purple-400" />
              <span>No credit card needed</span>
            </div>
            <div className="flex items-center gap-1.5 rounded-full border border-black-700/80 bg-black-800/60 px-3.5 py-1.5 backdrop-blur-sm">
              <Check className="h-3.5 w-3.5 text-purple-400" />
              <span>Quick workspace setup</span>
            </div>
          </div>

        </div>
      </section>

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* TRUSTED BY — owner-supplied logos (P6) */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <TrustedBy />

      {/* 2. BUILT TO START CONVERSATIONS — JSX bento (P6 rework) */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <BentoFeatures />

      {/* 3. ONE LIVE VIEW OF EVERY CAMPAIGN — interactive preview (P6) */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <LiveView />

      {/* 4. INTEGRATES WITH YOUR FAVORITE TOOLS — registry cards (P6) */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <HomeIntegrations />

      {/* 5. HOW IT WORKS — original section (replaces the removed testimonial wall) */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section id="how-it-works" className="relative overflow-hidden border-t border-black-700/80 bg-black-900 py-24 lg:py-32">

      <SectionGlow variant="blue" />

      <div className="pointer-events-none absolute right-10 top-1/2 h-[350px] w-[350px] -translate-y-1/2 rounded-full bg-purple-600/15 blur-[140px]" />
        <div className="section-container relative z-10">
          <div className="text-center">
            <h2 className="text-36 sm:text-48 font-bold text-white tracking-tight">
              From first list to live conversation
            </h2>
            <p className="mx-auto mt-6 max-w-2xl text-16 leading-relaxed text-black-300">
              One workspace follows the whole journey of a campaign, so nothing
              depends on spreadsheets, spare browser tabs or memory.
            </p>
          </div>

          <div className="mt-16 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {howItWorksSteps.map((s) => (
              <div key={s.step} className="glass-card-hover flex flex-col p-8">
                <span className="text-11 font-bold uppercase tracking-wider text-purple-400">
                  {s.step}
                </span>
                <h3 className="mt-4 text-18 font-bold leading-snug text-white">
                  {s.title}
                </h3>
                <p className="mt-3 text-14 leading-relaxed text-black-300">
                  {s.text}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* 6. PRICING THAT SCALES WITH YOUR GROWTH — artwork cards. */}
      {/* Rendered by the HomePricing client component so the billing      */}
      {/* toggle holds real state (model: src/lib/marketing-prices.ts).     */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <HomePricing />

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* 7. FREQUENTLY ASKED QUESTIONS */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden border-t border-black-700/80 py-24 lg:py-32">

      <SectionGlow variant="violet" />

      <div className="section-container relative z-10">
          <div className="mx-auto max-w-4xl">
            <div className="mb-12 text-center">
              <h2 className="text-36 sm:text-48 font-bold text-white tracking-tight">
                Common questions about NxtSend
              </h2>
            </div>
            <HomeFaq items={faqs} />
          </div>
        </div>
      </section>

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* 8. FINAL CTA */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden border-t border-black-700/80 bg-gradient-hero py-24 lg:py-32">
      <SectionGlow variant="teal" />
      <div className="pointer-events-none absolute inset-0 bg-radial-glow opacity-30" />
        <div className="section-container relative z-10 text-center">
          <div className="mx-auto max-w-3xl rounded-3xl border border-purple-500/30 bg-black-800/80 p-8 shadow-glow-purple/20 backdrop-blur-2xl sm:p-14">
            <h2 className="text-36 sm:text-48 font-extrabold text-white tracking-tight">
              Your next customers are already on LinkedIn
            </h2>
            <p className="mt-4 text-17 sm:text-20 text-black-300">
              Set up your workspace, connect your first profiles, and
              send a personalised email campaign today — while every reply waits for
              you in one place.
            </p>
            <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
              <Link
                href="/signup"
                className="group flex h-13 w-full items-center justify-center gap-2 rounded-full bg-gradient-brand px-9 text-16 font-semibold text-white shadow-glow-purple transition-all duration-300 hover:shadow-glow-orange hover:scale-105 sm:w-auto"
              >
                <span>Create your workspace</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
              </Link>
            </div>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-6 text-12 text-black-400">
              <span className="flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-green-400" /> No card required
                to start
              </span>
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-green-400" /> Protected
                sign-in
              </span>
              <span className="flex items-center gap-1.5">
                <Headphones className="h-3.5 w-3.5 text-green-400" /> Support on
                hand
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
