import {
  hubErrorResponse,
  hubJson,
  resolveHubGate,
} from "@/lib/integration-hub/route-helpers";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { looseObjectSchema } from "@/lib/validation/schemas";
import {
  createHubCredential,
  listHubCredentials,
} from "@/lib/integration-hub/hub-server";

export const dynamic = "force-dynamic";

interface Params {
  params: { slug: string };
}

/** GET …/integrations/[slug]/credentials — metadata + last4 only, never values. */
export async function GET(_req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  try {
    const credentials = await listHubCredentials(gate.mode, params.slug);
    return hubJson({ credentials }, { noStore: true });
  } catch (err) {
    return hubErrorResponse(err);
  }
}

/**
 * POST …/integrations/[slug]/credentials — store a value encrypted.
 * Disabled in Demo Mode (503): demo never persists credential values.
 */
export async function POST(req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  // SEC-07: transport gate (256 KiB cap + "must be a JSON object"). The field rules live in the Hub validate* function downstream.
  const parsedBody = await readValidatedJsonBody(req, looseObjectSchema);
  if (!parsedBody.ok) return parsedBody.response;
  try {
    const credential = await createHubCredential(
      gate.mode,
      gate.actor,
      params.slug,
      parsedBody.data
    );
    return hubJson({ credential }, { status: 201, noStore: true });
  } catch (err) {
    return hubErrorResponse(err);
  }
}
