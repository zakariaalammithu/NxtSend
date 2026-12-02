import {
  hubErrorResponse,
  hubJson,
  resolveHubGate,
} from "@/lib/integration-hub/route-helpers";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { looseObjectSchema } from "@/lib/validation/schemas";
import {
  deleteHubIntegration,
  getHubIntegrationDetail,
  updateHubIntegration,
} from "@/lib/integration-hub/hub-server";

export const dynamic = "force-dynamic";

interface Params {
  params: { slug: string };
}

/** GET …/integrations/[slug] — full detail (credentials are metadata-only). */
export async function GET(_req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  try {
    return hubJson(await getHubIntegrationDetail(gate.mode, params.slug));
  } catch (err) {
    return hubErrorResponse(err);
  }
}

/** PUT …/integrations/[slug] — update; status changes are audited from→to. */
export async function PUT(req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  // SEC-07: transport gate (256 KiB cap + "must be a JSON object"). The field rules live in the Hub validate* function downstream.
  const parsedBody = await readValidatedJsonBody(req, looseObjectSchema);
  if (!parsedBody.ok) return parsedBody.response;
  try {
    const integration = await updateHubIntegration(
      gate.mode,
      gate.actor,
      params.slug,
      parsedBody.data
    );
    return hubJson({ integration });
  } catch (err) {
    return hubErrorResponse(err);
  }
}

/** DELETE …/integrations/[slug] — delete (children cascade). */
export async function DELETE(_req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  try {
    return hubJson(await deleteHubIntegration(gate.mode, gate.actor, params.slug));
  } catch (err) {
    return hubErrorResponse(err);
  }
}
