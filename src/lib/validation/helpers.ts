/**
 * Validation enforcement helpers (SEC-07).
 *
 * Every mutating route should read its body through
 * readValidatedJsonBody() (session routes) or pass `{ body,
 * bodySchema }` to withRestRoute (REST routes). The contract:
 *  - Bodies larger than the cap → 413 (never parsed).
 *  - Unparseable / non-object JSON → 400.
 *  - Wrong types, missing required fields, oversized strings,
 *    over-long arrays → 400 with per-field messages (no internals,
 *    no stack traces, no raw payload echo).
 *  - Unknown fields: stripped by zod on REST schemas; rejected by
 *    strict admin schemas. Either way they never reach a repository.
 * Validation runs AFTER authentication in withRestRoute, so an
 * unauthenticated caller cannot probe the schemas.
 */

import { NextResponse } from "next/server";
import { type ZodError, type ZodType } from "zod";

/** Default JSON body cap for validated routes (256 KiB). */
export const MAX_JSON_BODY_BYTES = 256 * 1024;

export type BodyValidation<T> =
  | { ok: true; data: T }
  | { ok: false; issues: string[] };

/** Human-readable "path: message" list from a zod failure. */
export function formatZodIssues(error: ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "body";
    return `${path}: ${issue.message}`;
  });
}

/** Validates an already-parsed body against a schema. */
export function validateBody<T, I>(
  schema: ZodType<T, I>,
  body: unknown
): BodyValidation<T> {
  const result = schema.safeParse(body);
  if (result.success) return { ok: true, data: result.data };
  return { ok: false, issues: formatZodIssues(result.error) };
}

/** The 400 response for a failed body validation. */
export function invalidBodyResponse(issues: string[]): NextResponse {
  return NextResponse.json(
    { error: `Invalid request body: ${issues.join("; ")}`, code: "invalid_body" },
    { status: 400 }
  );
}

/** The 413 response for an over-cap body. */
export function bodyTooLargeResponse(maxBytes: number): NextResponse {
  return NextResponse.json(
    {
      error: `Request body too large (max ${Math.round(maxBytes / 1024)} KiB).`,
      code: "body_too_large",
    },
    { status: 413 }
  );
}

/**
 * Reads + validates a JSON request body with a byte cap. Returns the
 * typed data on success, or the ready-made error response to return
 * from the route on failure. (The failure member is a single
 * `{ok: false, response}` shape — never the `{ok: false, issues}`
 * shape of validateBody — so `if (!parsed.ok) return
 * parsed.response;` narrows cleanly in every route.)
 */
export async function readValidatedJsonBody<T, I>(
  req: Request,
  schema: ZodType<T, I>,
  opts: { maxBytes?: number; allowEmpty?: boolean } = {}
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  const maxBytes = opts.maxBytes ?? MAX_JSON_BODY_BYTES;
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, response: invalidBodyResponse(["body: could not be read"]) };
  }
  if (new TextEncoder().encode(text).length > maxBytes) {
    return { ok: false, response: bodyTooLargeResponse(maxBytes) };
  }
  if (!text.trim()) {
    // SEC-07: some routes legitimately accept an empty body (Hub
    // credential reveal/copy, copy-package — their validators treat
    // a missing body as `{}`). allowEmpty validates `{}` against
    // the schema instead of 400ing, so those routes keep working
    // while still getting the byte cap and field validation.
    if (opts.allowEmpty) {
      const validated = validateBody(schema, {});
      if (!validated.ok) {
        return { ok: false, response: invalidBodyResponse(validated.issues) };
      }
      return { ok: true, data: validated.data };
    }
    return { ok: false, response: invalidBodyResponse(["body: must not be empty"]) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, response: invalidBodyResponse(["body: invalid JSON"]) };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      response: invalidBodyResponse(["body: must be a JSON object"]),
    };
  }
  const validated = validateBody(schema, parsed);
  if (!validated.ok) {
    return { ok: false, response: invalidBodyResponse(validated.issues) };
  }
  return { ok: true, data: validated.data };
}
