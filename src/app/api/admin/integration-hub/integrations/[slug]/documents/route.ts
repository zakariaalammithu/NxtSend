import {
  hubErrorResponse,
  hubJson,
  resolveHubGate,
} from "@/lib/integration-hub/route-helpers";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { looseObjectSchema } from "@/lib/validation/schemas";
import {
  createHubDocument,
  listHubDocuments,
} from "@/lib/integration-hub/hub-server";

export const dynamic = "force-dynamic";

interface Params {
  params: { slug: string };
}

/** GET …/integrations/[slug]/documents — the integration's documents + Hub-global ones. */
export async function GET(_req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  try {
    return hubJson({
      documents: await listHubDocuments(gate.mode, params.slug),
    });
  } catch (err) {
    return hubErrorResponse(err);
  }
}

/** POST …/integrations/[slug]/documents — create a document (version 1). */
export async function POST(req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  // SEC-07: transport gate (256 KiB cap + "must be a JSON object"). The field rules live in the Hub validate* function downstream.
  const parsedBody = await readValidatedJsonBody(req, looseObjectSchema);
  if (!parsedBody.ok) return parsedBody.response;
  try {
    const document = await createHubDocument(
      gate.mode,
      gate.actor,
      params.slug,
      parsedBody.data
    );
    return hubJson({ document }, { status: 201 });
  } catch (err) {
    return hubErrorResponse(err);
  }
}
