/**
 * Adapter probe (INT-01, P0).
 *
 * The provider adapters (CRM / email-outreach / enrichment /
 * verification / Category-J) used to have NO production caller: the
 * verify route went through the separate verify.ts path, which
 * returns null for every Milestone-2 provider id, so Test Connection
 * answered 404 for all of them. This module wires the adapters into
 * the real execution path: POST /api/integrations/[id]/verify calls
 * probeProviderAdapter, which probes THROUGH the adapter (one safe,
 * read-only provider call) with the workspace's decrypted
 * credential, instead of the separate verify.ts path.
 *
 * This lives in a lib module (not in the route file) because Next.js
 * route modules may only export HTTP handlers — exporting a helper
 * from a route file breaks the generated route types.
 *
 * Probe shapes, one per adapter family:
 *  - CRM: createXAdapter().testConnection(credential).
 *  - Email-outreach: createXAdapter({ credential }).testConnection().
 *  - Balance: createXAdapter({ apiKey }).getCreditBalance() — ONLY
 *    for adapters whose getCreditBalance actually calls the provider
 *    (Hunter, Dropcontact, all five verifiers, GetLeads). A resolved
 *    call means the key was accepted (a 401 throws); a numeric
 *    balance is reported when the provider returns one.
 *  - Category-J testConnection: Cornersight ({ apiKey }) and
 *    HotHawk ({ credential }).
 *
 * Deliberately NOT in the map:
 *  - The five stubs (Clearbit, Trigify, Weezly, Persana, Factors) —
 *    removed from the registry by INT-02, so their ids 404 as
 *    unknown integrations.
 *  - Enrichment adapters whose getCreditBalance returns null WITHOUT
 *    calling the provider (Apollo, Apify, Clay, ContactOut, SalesQL,
 *    ZoomInfo) — listed in NO_LIVE_PROBE below. A probe built on
 *    their getCreditBalance would "verify" with ANY key, including
 *    an invalid one: fake verification. They get an honest
 *    "Connected (not verified) — no live probe exists" outcome
 *    instead of a 404 or a false pass.
 *  - Communication adapters (only a local checkConfiguration; a
 *    real sendNotification would send a notification — not a probe),
 *    productivity adapters (no probe method), automation adapters
 *    (no adapter files at all), and RB2B (webhook-only, no query
 *    API — see INT-07).
 */

import { getIntegrationDescriptor } from "./registry";
import type { VerifyOutcome } from "./types";
import {
  getDecryptedProviderCredential,
  type ProviderConnectionStore,
  type ProviderCredential,
} from "@/lib/integrations/providers/connections";
import { toProviderError } from "@/lib/integrations/providers/client";
// CRM adapters: factory takes no options; testConnection(credential)
// performs one read-only provider call.
import { createAttioAdapter } from "@/lib/integrations/providers/crm/attio/adapter";
import { createBreakcoldAdapter } from "@/lib/integrations/providers/crm/breakcold/adapter";
import { createCloseAdapter } from "@/lib/integrations/providers/crm/close/adapter";
import { createGoHighLevelAdapter } from "@/lib/integrations/providers/crm/gohighlevel/adapter";
import { createHubSpotAdapter } from "@/lib/integrations/providers/crm/hubspot/adapter";
import { createMondayAdapter } from "@/lib/integrations/providers/crm/monday/adapter";
import { createPipedriveAdapter } from "@/lib/integrations/providers/crm/pipedrive/adapter";
import { createSalesforceAdapter } from "@/lib/integrations/providers/crm/salesforce/adapter";
import { createZohoAdapter } from "@/lib/integrations/providers/crm/zoho/adapter";
// Email-outreach adapters: factory takes { credential };
import { createEmailBisonAdapter } from "@/lib/integrations/providers/email-outreach/emailbison/adapter";
import { createInstantlyAdapter } from "@/lib/integrations/providers/email-outreach/instantly/adapter";
import { createLemlistAdapter } from "@/lib/integrations/providers/email-outreach/lemlist/adapter";
import { createMailshakeAdapter } from "@/lib/integrations/providers/email-outreach/mailshake/adapter";
import { createMasterInboxAdapter } from "@/lib/integrations/providers/email-outreach/masterinbox/adapter";
import { createReplyioAdapter } from "@/lib/integrations/providers/email-outreach/reply/adapter";
import { createSmartleadAdapter } from "@/lib/integrations/providers/email-outreach/smartlead/adapter";
import { createSmartReachAdapter } from "@/lib/integrations/providers/email-outreach/smartreach/adapter";
import { createSnovioAdapter } from "@/lib/integrations/providers/email-outreach/snov/adapter";
import { createWoodpeckerAdapter } from "@/lib/integrations/providers/email-outreach/woodpecker/adapter";
// Enrichment / verification / Category-J adapters with a real
// read-only probe: getCreditBalance() makes a live provider call.
import { createHunterAdapter } from "@/lib/integrations/providers/enrichment/hunter/adapter";
import { createDropcontactAdapter } from "@/lib/integrations/providers/enrichment/dropcontact/adapter";
import { createBouncerAdapter } from "@/lib/integrations/providers/verification/bouncer/adapter";
import { createHunterVerifierAdapter } from "@/lib/integrations/providers/verification/hunter-verifier/adapter";
import { createMillionVerifierAdapter } from "@/lib/integrations/providers/verification/millionverifier/adapter";
import { createNeverBounceAdapter } from "@/lib/integrations/providers/verification/neverbounce/adapter";
import { createZeroBounceAdapter } from "@/lib/integrations/providers/verification/zerobounce/adapter";
import { createCornersightAdapter } from "@/lib/integrations/providers/category-j/cornersight/adapter";
import { createHotHawkAdapter } from "@/lib/integrations/providers/category-j/hothawk/adapter";
import { createGetLeadsAdapter } from "@/lib/integrations/providers/category-j/getleads/adapter";

type AdapterProbe = (
  credential: ProviderCredential
) => Promise<{ ok: boolean; detail: string }>;

function balanceProbe(
  label: string,
  create: (apiKey: string) => { getCreditBalance: () => Promise<number | null> }
): AdapterProbe {
  return async (credential) => {
    const apiKey = credential.apiKey ?? credential.accessToken;
    if (!apiKey) {
      return { ok: false, detail: `${label} API key is missing from the stored credential.` };
    }
    const balance = await create(apiKey).getCreditBalance();
    return {
      ok: true,
      detail:
        typeof balance === "number"
          ? `${label} account reachable (${balance} credits remaining).`
          : `${label} account reachable (provider returned no balance).`,
    };
  };
}

const ADAPTER_PROBES: Record<string, AdapterProbe> = {
  // CRM
  attio: (c) => createAttioAdapter().testConnection(c),
  breakcold: (c) => createBreakcoldAdapter().testConnection(c),
  close: (c) => createCloseAdapter().testConnection(c),
  gohighlevel: (c) => createGoHighLevelAdapter().testConnection(c),
  hubspot: (c) => createHubSpotAdapter().testConnection(c),
  monday: (c) => createMondayAdapter().testConnection(c),
  pipedrive: (c) => createPipedriveAdapter().testConnection(c),
  salesforce: (c) => createSalesforceAdapter().testConnection(c),
  zoho: (c) => createZohoAdapter().testConnection(c),
  // Email-outreach
  emailbison: (c) => createEmailBisonAdapter({ credential: c }).testConnection(),
  instantly: (c) => createInstantlyAdapter({ credential: c }).testConnection(),
  lemlist: (c) => createLemlistAdapter({ credential: c }).testConnection(),
  mailshake: (c) => createMailshakeAdapter({ credential: c }).testConnection(),
  masterinbox: (c) => createMasterInboxAdapter({ credential: c }).testConnection(),
  reply: (c) => createReplyioAdapter({ credential: c }).testConnection(),
  smartlead: (c) => createSmartleadAdapter({ credential: c }).testConnection(),
  smartreach: (c) => createSmartReachAdapter({ credential: c }).testConnection(),
  snov: (c) => createSnovioAdapter({ credential: c }).testConnection(),
  woodpecker: (c) => createWoodpeckerAdapter({ credential: c }).testConnection(),
  // Enrichment with a live balance endpoint
  hunter: balanceProbe("Hunter.io", (apiKey) => createHunterAdapter({ apiKey })),
  dropcontact: balanceProbe("Dropcontact", (apiKey) =>
    createDropcontactAdapter({ apiKey })
  ),
  // Verification (all five make a live balance call)
  bouncer: balanceProbe("Bouncer", (apiKey) => createBouncerAdapter({ apiKey })),
  "hunter-verifier": balanceProbe("Hunter Verifier", (apiKey) =>
    createHunterVerifierAdapter({ apiKey })
  ),
  millionverifier: balanceProbe("MillionVerifier", (apiKey) =>
    createMillionVerifierAdapter({ apiKey })
  ),
  neverbounce: balanceProbe("NeverBounce", (apiKey) =>
    createNeverBounceAdapter({ apiKey })
  ),
  zerobounce: balanceProbe("ZeroBounce", (apiKey) =>
    createZeroBounceAdapter({ apiKey })
  ),
  // Category-J
  cornersight: (c) => {
    const apiKey = c.apiKey ?? c.accessToken;
    if (!apiKey) {
      return Promise.resolve({
        ok: false,
        detail: "Cornersight API key is missing from the stored credential.",
      });
    }
    return createCornersightAdapter({ apiKey }).testConnection();
  },
  hothawk: (c) => createHotHawkAdapter({ credential: c }).testConnection(),
  getleads: balanceProbe("GetLeads", (apiKey) => createGetLeadsAdapter({ apiKey })),
};

/** Enrichment adapters with a stored credential but no safe live probe.
 * Note the shared "snov" id is NOT here: the enrichment Snov adapter
 * and the email-outreach Snov adapter both register id "snov", and
 * the outreach probe (createSnovioAdapter testConnection) is live,
 * so it covers the id. */
const NO_LIVE_PROBE: ReadonlySet<string> = new Set([
  "apollo",
  "apify",
  "clay",
  "contactout",
  "salesql",
  "zoominfo",
]);

/**
 * Probes one provider through its adapter. Returns null when the id
 * has no adapter probe at all (the caller falls through to
 * verifyIntegration). A missing credential is "Not Connected"
 * (attempted: false); a no-probe id with a stored credential is
 * "Connected but Not Verified" (attempted: false — nothing was
 * called, and the message says so). Takes a connection store (the
 * route passes the Supabase store; tests pass the memory store).
 */
export async function probeProviderAdapter(
  id: string,
  workspaceId: string,
  store: ProviderConnectionStore
): Promise<VerifyOutcome | null> {
  const probe = ADAPTER_PROBES[id];
  const noProbe = NO_LIVE_PROBE.has(id);
  if (!probe && !noProbe) return null;
  const descriptor = getIntegrationDescriptor(id);
  const label = descriptor?.name ?? id;
  const checkedAt = new Date().toISOString();
  const credential = await getDecryptedProviderCredential(store, workspaceId, id);
  if (!credential) {
    return {
      integrationId: id,
      status: "Not Connected",
      ok: false,
      attempted: false,
      checkedAt,
      message: `No credential stored for ${label} yet — connect it first.`,
    };
  }
  if (noProbe) {
    return {
      integrationId: id,
      status: "Connected but Not Verified",
      ok: false,
      attempted: false,
      checkedAt,
      message:
        `${label} is connected (credential stored), but no live probe exists for it yet: ` +
        "the provider exposes no read-only endpoint this route can call without spending credits, " +
        "so verification is not attempted. Connection state reflects the stored credential only.",
    };
  }
  try {
    const result = await probe(credential);
    return {
      integrationId: id,
      status: result.ok ? "Connected and Verified" : "Error",
      ok: result.ok,
      attempted: true,
      checkedAt,
      message: result.detail,
    };
  } catch (err) {
    return {
      integrationId: id,
      status: "Error",
      ok: false,
      attempted: true,
      checkedAt,
      message: toProviderError(err).message,
    };
  }
}
