/**
 * n8n API-key management — session-authenticated (the signed-in
 * user manages keys for their own workspace).
 *
 *  GET    /api/integrations/n8n/api-keys — list keys (public fields only)
 *  POST   /api/integrations/n8n/api-keys — create a key; body
 *         {name, scopes, expires_at?}; the key value is returned
 *         ONCE in this response and never again.
 *  DELETE /api/integrations/n8n/api-keys?id=… — revoke a key.
 *
 * Demo Mode refuses (503): demo data is never exposed to an
 * external integration, and demo has no session system. The key
 * value is never logged and `key_hash` is never returned.
 */

import { NextResponse } from "next/server";
import { resolveCenterContext } from "@/lib/integrations-center/server";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { apiKeyCreateSchema } from "@/lib/validation/schemas";
import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
  type ApiKeyScope,
} from "@/lib/integrations/n8n/api-keys";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const ctx = await resolveCenterContext();
  if (!ctx.ok) return ctx.response;
  if (ctx.mode === "demo") {
    return NextResponse.json(
      { error: "n8n API keys are unavailable in Demo Mode." },
      { status: 503 }
    );
  }
  if (!ctx.admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const keys = await listApiKeys(ctx.admin, ctx.workspaceId);
    return NextResponse.json({ keys, count: keys.length });
  } catch (err) {
    console.error("[NxtSend] n8n API-key list failed:", err);
    return NextResponse.json(
      { error: "Could not list API keys.", code: "internal_error" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const ctx = await resolveCenterContext({ forWrite: true });
  if (!ctx.ok) return ctx.response;
  if (ctx.mode === "demo") {
    return NextResponse.json(
      { error: "n8n API keys are unavailable in Demo Mode." },
      { status: 503 }
    );
  }
  if (!ctx.admin || !ctx.userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // SEC-07: the body (name, scopes, expires_at) is validated before
  // the key is created — unknown scopes are rejected (400) instead of
  // silently dropped, and the size cap (256 KiB) applies.
  const parsedBody = await readValidatedJsonBody(req, apiKeyCreateSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;
  // No `.default()` in the shim: missing name/scopes default here.
  const scopes = (body.scopes ?? []) as ApiKeyScope[];
  try {
    const created = await createApiKey(ctx.admin, {
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      name: body.name ?? "",
      scopes,
      expiresAt: body.expires_at ?? null,
    });
    if (!created.ok) {
      return NextResponse.json(
        { error: created.error, code: created.code },
        { status: 400 }
      );
    }
    // The key value is returned exactly ONCE, here. Never log it.
    return NextResponse.json(
      {
        id: created.id,
        name: created.name,
        scopes: created.scopes,
        expires_at: created.expires_at,
        created_at: created.created_at,
        key: created.key,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[NxtSend] n8n API-key create failed:", err);
    return NextResponse.json(
      { error: "Could not create an API key.", code: "internal_error" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  const ctx = await resolveCenterContext({ forWrite: true });
  if (!ctx.ok) return ctx.response;
  if (ctx.mode === "demo") {
    return NextResponse.json(
      { error: "n8n API keys are unavailable in Demo Mode." },
      { status: 503 }
    );
  }
  if (!ctx.admin) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!id) {
    return NextResponse.json({ error: "id is required." }, { status: 400 });
  }
  try {
    const revoked = await revokeApiKey(ctx.admin, ctx.workspaceId, id);
    if (!revoked.ok) {
      return NextResponse.json(
        { error: "API key not found in this workspace.", code: "not_found" },
        { status: 404 }
      );
    }
    return NextResponse.json({ id, revoked: true });
  } catch (err) {
    console.error("[NxtSend] n8n API-key revoke failed:", err);
    return NextResponse.json(
      { error: "Could not revoke the API key.", code: "internal_error" },
      { status: 500 }
    );
  }
}
