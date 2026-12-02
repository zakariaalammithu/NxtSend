import { withRestRoute } from "@/lib/integrations/rest/route-helpers";
import { ACTIVEPIECES_PLATFORM } from "@/lib/integrations/rest/config";
import { restLaunchCampaign } from "@/lib/integrations/rest/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /v1/campaigns/:id/launch — draft -> active. Reuses the
 * wizard's validateCampaignLaunch plus the LNK-03 LinkedIn-provider
 * guard (see restLaunchCampaign). Blockers answer 400
 * (launch_blocked); a LinkedIn-step campaign with no connected
 * provider answers 422 (linkedin_provider_required).
 */
export async function POST(
  req: Request,
  { params }: { params: { id: string } }
) {
  return withRestRoute(req, ACTIVEPIECES_PLATFORM, "write", (ctx, deps) =>
    restLaunchCampaign(ctx, deps, params.id)
  );
}
