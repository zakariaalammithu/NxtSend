import { NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase/server";
import { getDataMode } from "@/lib/data/mode";
import { handleTranslateRequest } from "@/lib/ai/translate";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { looseObjectSchema } from "@/lib/validation/schemas";

/**
 * POST /api/voice/translate
 *
 * Translates composer / transcript text between voice-catalogue
 * languages through the configured AI provider (same stack + state
 * honesty as /api/ai/draft): Demo Mode returns the labelled
 * "simulated" state with NO translation performed; no key returns
 * not_configured; live mode requires a session.
 */
export async function POST(req: Request) {
  const mode = getDataMode();
  let user: { id: string; status?: string } | null = null;

  if (mode !== "demo") {
    const supabase = await createServerClient();
    if (supabase) {
      const {
        data: { user: authUser },
      } = await supabase.auth.getUser();
      if (authUser) {
        const { data: profile } = await supabase
          .from("profiles")
          .select("status")
          .eq("id", authUser.id)
          .maybeSingle();
        user = {
          id: authUser.id,
          status: (profile?.status as string | undefined) ?? "active",
        };
      }
    }
  }

  // SEC-07: transport gate only (256 KiB cap + "must be a JSON
  // object") — the field rules (text/targetLanguage, 5,000-char
  // limit) live in handleTranslateRequest, which returns its own
  // per-field errors in the client's expected shape.
  const parsedBody = await readValidatedJsonBody(req, looseObjectSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body: unknown = parsedBody.data;

  const result = await handleTranslateRequest({ mode, user, body });
  return NextResponse.json(result.body, { status: result.httpStatus });
}
