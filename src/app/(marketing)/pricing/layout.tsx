import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Pricing Plans — Simple, Transparent Pricing",
  description:
    "Choose the right plan for your outreach scale. Flat monthly rates — no free trial, no per-seat pricing. Free, Starter, Growth, and Agency tiers.",
};

export default function PricingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
