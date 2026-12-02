import { Fragment } from "react";
import { SectionGlow } from "@/components/marketing/SectionGlow";
import Link from "next/link";
import type { Metadata } from "next";
import {
  ArrowRight,
  Check,
  X,
  ShieldCheck,
  Headphones,
} from "lucide-react";
import { HomeFaq } from "@/components/marketing/HomeFaq";
import { PricingCards } from "@/components/marketing/PricingCards";
import { BillingProvider } from "@/components/marketing/BillingContext";
import { CompareTableHead } from "@/components/marketing/CompareTableHead";

export const metadata: Metadata = {
  title: { absolute: "NxtSend Pricing – Transparent Plans for LinkedIn Automation" },
  description:
    "Compare NxtSend plans for solo senders, teams and agencies. Flat monthly pricing — Free $0, Starter $49, Growth $149, Agency $299 — with yearly billing at 25% off.",
};

/* ── Feature comparison table ──────────────────────────────────────────── */
/* Cell values: "check" = included, "x" = not included, otherwise literal  */
/* text (e.g. "Unlimited", "Not Applicable").                               */
/* Column order: Free · Starter · Growth · Agency.                          */
/*                                                                          */
/* Honesty (Fix-Bill, BILL-02): every row here is something the product    */
/* actually does today. Removed rows: rented profiles, profile viewing,     */
/* connection invitations, messaging requests, free in-mail allowances,    */
/* endorsements, reactions, video-message steps, LinkedIn search, event/group   */
/* lists, 1st-degree filtering, region-matched and own IPs, no-password    */
/* sign-in, person/company exclusion lists, split testing, lead            */
/* distribution from external search tools, timezone sending and the       */
/* whole rebranding group (a fully rebranded product is not something      */
/* we offer today).                                                         */
/* Qualified rows say so in their note: voice messages are email           */
/* attachments only; variables and tags apply where stated; warm-up and    */
/* caps apply to email until a LinkedIn provider exists; translation       */
/* needs a connected AI provider; analytics covers email outreach.          */
type CompareCell = "check" | "x" | string;

interface CompareRow {
  name: string;
  note?: string;
  cells: [CompareCell, CompareCell, CompareCell, CompareCell];
}

interface CompareGroup {
  title: string;
  rows: CompareRow[];
}

const comparisonGroups: CompareGroup[] = [
  {
    title: "Everyday essentials",
    rows: [
      {
        name: "Multi-step email sequences",
        note: "Email steps with delays between them",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "Personalisation variables",
        note: "Custom variables resolve in email steps",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "Voice messages",
        note: "Recorded in the app and delivered as email attachments only",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "File attachments",
        note: "Share files in email steps and the email inbox",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "Analytics & reporting",
        note: "Workspace and campaign reporting for email outreach",
        cells: ["check", "check", "check", "check"],
      },
    ],
  },
  {
    title: "Campaign starting points",
    rows: [
      { name: "Your own uploaded list", cells: ["check", "check", "check", "check"] },
    ],
  },
  {
    title: "Protection & account safety",
    rows: [
      {
        name: "Controls for inbox privacy",
        note: "Limit inbox access to conversations that started through NxtSend campaigns",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "Built-in activity caps",
        note: "Email sending caps; LinkedIn caps apply only once a LinkedIn provider is connected",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "Gradual account warm-up",
        note: "Warm-up pacing applies to email sending; LinkedIn warm-up applies only once a LinkedIn provider is connected",
        cells: ["check", "check", "check", "check"],
      },
    ],
  },
  {
    title: "Tuning campaign performance",
    rows: [
      {
        name: "Workspace-wide analytics",
        note: "Reporting for email outreach",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "Tags & labels for organisation",
        note: "Lead tags",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "Reusable custom variables",
        note: "In email steps",
        cells: ["check", "check", "check", "check"],
      },
      {
        name: "Automatic message translation",
        note: "Requires a connected AI provider",
        cells: ["check", "check", "check", "check"],
      },
    ],
  },
  {
    title: "Working as a team",
    rows: [
      { name: "No cap on team members", cells: ["check", "check", "check", "check"] },
      { name: "Role & permission controls", cells: ["check", "check", "check", "check"] },
    ],
  },
];

/* ── FAQ ─────────────────────────────────────────────────────────────────── */
const faqs = [
  {
    question: "Can I rent LinkedIn profiles for outreach inside NxtSend?",
    answer:
      "Not today — rented LinkedIn profiles are not something we offer. There is no avatar rental or ordering flow in NxtSend.",
  },
  {
    question:
      "What if I would rather use my own LinkedIn profiles instead of renting?",
    answer:
      "That works. NxtSend is a complete outreach platform on its own, and you can connect your own LinkedIn profiles to a workspace.",
  },
  {
    question: "Is a free trial available?",
    answer:
      "No — there is no free trial. You can start on the Free plan instead: it costs nothing and needs no card.",
  },
  {
    question: "Can I try NxtSend for free?",
    answer:
      "Yes — the Free plan is free, with no card required. Upgrade to a paid plan whenever you need higher limits.",
  },
  {
    question: "Can existing connections be messaged too?",
    answer:
      "Yes — seven campaign types are built for first-degree connections, with detailed filters and criteria to help you pick exactly who receives them.",
  },
  {
    question: "Do I have to give you my LinkedIn password to connect an account?",
    answer:
      "No. Connecting a profile never means handing your password to NxtSend — the app does not ask for, store or reuse LinkedIn passwords. You link the account by following the connection steps inside your workspace instead.",
  },
  {
    question: "Does NxtSend work alongside Sales Navigator?",
    answer:
      "Not today — Sales Navigator searches are not something we offer. Audiences come from your own lead lists, imported as a CSV.",
  },
  {
    question: "What branding options are available for agencies?",
    answer:
      "A fully white-labelled product is not something we offer today. What agencies can brand today includes selected parts of the experience — the LinkedIn connection flow and client reporting among them — so client-facing surfaces carry your identity where it counts.",
  },
  {
    question: "Are proxies included, or should I supply my own?",
    answer:
      "Neither — proxies are not something we offer today, and there is no region-matched IP routing in the product.",
  },
];

function CompareCellValue({ value }: { value: CompareCell }) {
  if (value === "check") {
    return <Check className="mx-auto h-5 w-5 text-purple-400" />;
  }
  if (value === "x") {
    return <X className="mx-auto h-5 w-5 text-black-500" />;
  }
  return <span className="font-semibold text-white">{value}</span>;
}

export default function PricingPage() {
  return (
    <div className="relative overflow-hidden bg-black-900">
      {/* BillingProvider spans the plan cards and the comparison table so
          every Monthly/Yearly toggle on this page shares one state. */}
      <BillingProvider>
      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* HERO + PLAN CARDS */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden pt-12 pb-24 lg:pt-20">

      <SectionGlow variant="emerald" />

      <div className="pointer-events-none absolute -top-40 left-1/2 h-[500px] w-[800px] -translate-x-1/2 rounded-full bg-purple-600/20 blur-[130px]" />
        <div className="section-container relative z-10">
          <div className="mx-auto max-w-3xl text-center">
            <h1 className="text-40 sm:text-54 font-extrabold tracking-tight text-white">
              Pricing that grows as your outreach does
            </h1>
            <p className="mt-4 text-16 sm:text-18 leading-relaxed text-black-300">
              Every plan includes the core platform. Choose the setup that
              fits your team today, and upgrade, downgrade or cancel whenever
              things change.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-2 sm:gap-4 text-13 text-black-400">
              <div className="flex items-center gap-1.5 rounded-full border border-black-700/80 bg-black-800/60 px-3.5 py-1.5 backdrop-blur-sm">
                <Check className="h-3.5 w-3.5 text-purple-400" />
                <span>Free plan included</span>
              </div>
              <div className="flex items-center gap-1.5 rounded-full border border-black-700/80 bg-black-800/60 px-3.5 py-1.5 backdrop-blur-sm">
                <Check className="h-3.5 w-3.5 text-purple-400" />
                <span>No card required</span>
              </div>
              <div className="flex items-center gap-1.5 rounded-full border border-black-700/80 bg-black-800/60 px-3.5 py-1.5 backdrop-blur-sm">
                <Check className="h-3.5 w-3.5 text-purple-400" />
                <span>Ready in minutes</span>
              </div>
            </div>
          </div>

          <div className="mt-12">
            <PricingCards />
          </div>
        </div>
      </section>

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* FEATURE COMPARISON TABLE */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden border-t border-black-700/80 py-24">

      <SectionGlow variant="blue" />

      <div className="section-container relative z-10">
          <div className="overflow-x-auto rounded-2xl border border-black-700 bg-black-800/40 backdrop-blur-md">
            <table className="w-full min-w-[720px] border-collapse text-left text-13">
              <CompareTableHead />
              <tbody className="divide-y divide-black-800">
                {comparisonGroups.map((group) => (
                  <Fragment key={group.title}>
                    <tr className="bg-black-900/90">
                      <td
                        colSpan={5}
                        className="px-5 py-4 text-15 font-bold text-white sm:px-6"
                      >
                        {group.title}
                      </td>
                    </tr>
                    {group.rows.map((row) => (
                      <tr key={row.name} className="table-row-hover">
                        <td className="px-5 py-3.5 font-medium text-white sm:px-6">
                          {row.name}
                          {row.note && (
                            <span className="mt-0.5 block text-12 font-normal leading-relaxed text-black-500">
                              {row.note}
                            </span>
                          )}
                        </td>
                        {row.cells.map((cell, i) => (
                          <td key={i} className="px-5 py-3.5 text-center sm:px-6">
                            <CompareCellValue value={cell} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
      </BillingProvider>

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* FREQUENTLY ASKED QUESTIONS */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden border-t border-black-700/80 bg-black-800/40 py-24">

      <SectionGlow variant="violet" />

      <div className="section-container relative z-10">
          <div className="mx-auto max-w-4xl">
            <div className="mb-12 text-center">
              <h2 className="text-36 sm:text-48 font-bold tracking-tight text-white">
                Answers to common questions
              </h2>
            </div>
            <HomeFaq items={faqs} />
          </div>
        </div>
      </section>

      {/* ──────────────────────────────────────────────────────────────────── */}
      {/* START SCALING YOUR OUTREACH TODAY */}
      {/* ──────────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden border-t border-black-700/80 bg-gradient-hero py-24">
      <SectionGlow variant="teal" />
      <div className="pointer-events-none absolute inset-0 bg-radial-glow opacity-30" />
        <div className="section-container relative z-10 text-center">
          <div className="mx-auto max-w-3xl rounded-3xl border border-purple-500/30 bg-black-800/80 p-8 shadow-glow-purple/20 backdrop-blur-2xl sm:p-14">
            <h2 className="text-36 sm:text-48 font-extrabold tracking-tight text-white">
              Start building a bigger LinkedIn pipeline
            </h2>
            <p className="mt-4 text-17 sm:text-20 text-black-300">
              Bring your campaigns, replies and leads into one place, and run
              LinkedIn outreach that is easier to manage and easier to grow.
              Create your account to begin.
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
                <Check className="h-3.5 w-3.5 text-green-400" /> No card
                required
              </span>
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-green-400" /> Secure
                by design
              </span>
              <span className="flex items-center gap-1.5">
                <Headphones className="h-3.5 w-3.5 text-green-400" /> Support
                around the clock
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
