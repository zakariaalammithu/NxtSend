import {
  hubErrorResponse,
  hubJson,
  resolveHubGate,
} from "@/lib/integration-hub/route-helpers";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { looseObjectSchema } from "@/lib/validation/schemas";
import {
  createHubIntegration,
  listHubIntegrations,
} from "@/lib/integration-hub/hub-server";

export const dynamic = "force-dynamic";

/** GET /api/admin/integration-hub/integrations — list integration records. */
export async function GET() {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  try {
    return hubJson({ integrations: await listHubIntegrations(gate.mode) });
  } catch (err) {
    return hubErrorResponse(err);
  }
}

/** POST /api/admin/integration-hub/integrations — create (draft/configuring only). */
export async function POST(req: Request) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  // SEC-07: transport gate (256 KiB cap + "must be a JSON object"). The field rules live in the Hub validate* function downstream.
  const parsedBody = await readValidatedJsonBody(req, looseObjectSchema);
  if (!parsedBody.ok) return parsedBody.response;
  try {
    const integration = await createHubIntegration(
      gate.mode,
      gate.actor,
      parsedBody.data
    );
    return hubJson({ integration }, { status: 201 });
  } catch (err) {
    return hubErrorResponse(err);
  }
}
