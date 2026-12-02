import type { Metadata } from "next";
import SignupForm from "./SignupForm";
import { getIntegrationDescriptor } from "@/lib/integrations-center/registry";

export const metadata: Metadata = {
  title: "Sign Up",
  description: "Create your NxtSend account and launch automated multichannel outreach",
};

export default function SignupPage({
  searchParams,
}: {
  searchParams?: { redirect?: string; error?: string; integration?: string };
}) {
  // Same contract as /login: `redirect` is the canonical post-login
  // target (middleware-emitted, sanitised in the form); `error`
  // carries a safe error code. See src/lib/auth/oauth.ts.
  //
  // UI-28: `?integration=<slug>` comes from the marketing
  // Integrations Explorer (/signup?integration=<slug>). The slug is
  // resolved server-side against the Integration Center registry so
  // the form can show the chosen integration's context — never a
  // fabricated connection promise: an unknown slug, or a slug whose
  // entry is "info"/"unsupported" (no public API), renders an honest
  // "not available to connect" note instead.
  const slug = searchParams?.integration?.trim() || undefined;
  const descriptor = slug ? getIntegrationDescriptor(slug) : null;
  const integration = slug
    ? {
        slug,
        name: descriptor?.name ?? null,
        tagline: descriptor?.tagline ?? null,
        kind: descriptor?.kind ?? null,
      }
    : null;
  return (
    <SignupForm
      redirect={searchParams?.redirect}
      errorCode={searchParams?.error}
      integration={integration}
    />
  );
}
