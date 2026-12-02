import {
  hubErrorResponse,
  hubJson,
  resolveHubGate,
} from "@/lib/integration-hub/route-helpers";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { disclosureSchema } from "@/lib/validation/schemas";
import { revealHubCredential } from "@/lib/integration-hub/hub-server";

export const dynamic = "force-dynamic";

interface Params {
  params: { id: string };
}

/**
 * POST …/credentials/[id]/reveal — strict-audited disclosure.
 * The audit row is written BEFORE decryption; if the audit insert
 * fails the request fails (500) and no value is returned. The value
 * appears ONLY in this response. Refused in Demo Mode (503).
 */
export async function POST(req: Request, { params }: Params) {
  const gate = await resolveHubGate();
  if (!gate.ok) return gate.response;
  // SEC-07: the body is validated before the disclosure/copy is built. The body may be empty (allowEmpty) — the Hub validator treats a missing body as {}.
  const parsedBody = await readValidatedJsonBody(req, disclosureSchema, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody.response;
  try {
    const result = await revealHubCredential(
      gate.mode,
      gate.actor,
      params.id,
      parsedBody.data
    );
    return hubJson(result, { noStore: true });
  } catch (err) {
    return hubErrorResponse(err);
  }
}
