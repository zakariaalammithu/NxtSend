import Link from "next/link";
import { SectionGlow } from "@/components/marketing/SectionGlow";
import type { Metadata } from "next";
import {
  ArrowRight,
  Check,
  ShieldCheck,
  MessageCircle,
} from "lucide-react";
import { AcademySeries } from "@/components/marketing/AcademySeries";

export const metadata: Metadata = {
  title: { absolute: "NxtSend Academy – Learn LinkedIn outreach step by step" },
  description:
    "Work through the NxtSend Academy syllabus: account setup, audience targeting, message writing, follow-up sequences, inbox habits and reading your campaign results.",
};

export default function AcademyPage() {
  return (
    <div className="relative overflow-hidden bg-black-900">
      <SectionGlow variant="emerald" />
      {/* Hero + course series (client component) */}
      <AcademySeries />

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* FINAL CTA                                                           */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden border-t border-black-700/80 bg-gradient-hero py-24">
      <SectionGlow variant="teal" />
      <div className="pointer-events-none absolute inset-0 bg-radial-glow opacity-30" />
        <div className="section-container relative z-10 text-center">
          <div className="mx-auto max-w-3xl rounded-3xl border border-purple-500/30 bg-black-800/80 p-8 shadow-glow-purple/20 backdrop-blur-2xl sm:p-14">
            <h2 className="text-36 sm:text-48 font-extrabold tracking-tight text-white">
              Ready to put the lessons into practice?
            </h2>
            <p className="mt-4 text-17 sm:text-20 text-black-300">
              Open your workspace, connect an account and work through your
              first campaign at your own pace — the Academy syllabus stays
              here whenever you need to revisit a step.
            </p>
            <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
              <Link
                href="/signup"
                className="group flex h-13 w-full items-center justify-center gap-2 rounded-full bg-gradient-brand px-9 text-16 font-semibold text-white shadow-glow-purple transition-all duration-300 hover:shadow-glow-orange hover:scale-105 sm:w-auto"
              >
                <span>Get started</span>
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
              </Link>
            </div>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-6 text-12 text-black-400">
              <span className="flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-green-400" /> No credit card
              </span>
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-green-400" /> Safe
                &amp; secure
              </span>
              <Link
                href="/contact"
                className="flex items-center gap-1.5 transition-colors hover:text-white"
              >
                <MessageCircle className="h-3.5 w-3.5 text-green-400" />{" "}
                Questions? Contact us
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
