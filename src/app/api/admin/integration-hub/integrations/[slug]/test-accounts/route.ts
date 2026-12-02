import {
  hubErrorResponse,
  hubJson,
  resolveHubGate,
} from "@/lib/integration-hub/route-helpers";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { looseObjectSchema } from "@/lib/validation/schemas";
import {
  createHubTestAccount,
  listHubTestAccounts,
} from "@/lib/integration-hub/hub-server";

export const dynamic = "force-dynamic";

interface Params {
  params: { slug: string };
}

/** GET …/integrations/[slug]/test-accounts — accounts (passwords are vault references only). */
export async function GET(_req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  try {
    return hubJson({
      test_accounts: await listHubTestAccounts(gate.mode, params.slug),
    });
  } catch (err) {
    return hubErrorResponse(err);
  }
}

/** POST …/integrations/[slug]/test-accounts — a password FIELD is rejected; use password_credential_id. */
export async function POST(req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  // SEC-07: transport gate (256 KiB cap + "must be a JSON object"). The field rules live in the Hub validate* function downstream.
  const parsedBody = await readValidatedJsonBody(req, looseObjectSchema);
  if (!parsedBody.ok) return parsedBody.response;
  try {
    const test_account = await createHubTestAccount(
      gate.mode,
      gate.actor,
      params.slug,
      parsedBody.data
    );
    return hubJson({ test_account }, { status: 201 });
  } catch (err) {
    return hubErrorResponse(err);
  }
}
