import {
  hubErrorResponse,
  hubJson,
  resolveHubGate,
} from "@/lib/integration-hub/route-helpers";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { looseObjectSchema } from "@/lib/validation/schemas";
import { updateHubChecklistState } from "@/lib/integration-hub/hub-server";

export const dynamic = "force-dynamic";

interface Params {
  params: { slug: string; itemId: string };
}

/**
 * PUT …/integrations/[slug]/checklist-state/[itemId] — upsert tracker
 * state for one item (sets completed_at when the state is done).
 */
export async function PUT(req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  // SEC-07: transport gate (256 KiB cap + "must be a JSON object"). The field rules live in the Hub validate* function downstream.
  const parsedBody = await readValidatedJsonBody(req, looseObjectSchema);
  if (!parsedBody.ok) return parsedBody.response;
  try {
    const state = await updateHubChecklistState(
      gate.mode,
      gate.actor,
      params.slug,
      params.itemId,
      parsedBody.data
    );
    return hubJson({ state });
  } catch (err) {
    return hubErrorResponse(err);
  }
}
