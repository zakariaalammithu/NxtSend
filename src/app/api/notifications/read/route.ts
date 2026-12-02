/**
 * Mark notifications read — POST /api/notifications/read (P5 Stage D).
 *
 * Body: { id } marks one notification read; { all: true } marks the
 * whole workspace list read. Same guard + store resolution as
 * GET /api/notifications; the store always filters by the caller's
 * workspace, so an id from another workspace simply reports
 * `marked: false` — it can never be read-marked across tenants.
 */

import { NextResponse } from "next/server";
import { resolveNotificationStore } from "../route";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { notificationReadSchema } from "@/lib/validation/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const resolved = await resolveNotificationStore();
  if (!resolved.ok) return resolved.response;

  // SEC-07: `{id?} | {all: true}` is validated before the store
  // call (256 KiB cap); the "provide id or all" check below stays.
  const parsedBody = await readValidatedJsonBody(req, notificationReadSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;

  try {
    if (body.all === true) {
      const count = await resolved.store.markAllRead(resolved.workspaceId);
      return NextResponse.json({ marked: count });
    }
    if (typeof body.id === "string" && body.id) {
      const marked = await resolved.store.markRead(
        resolved.workspaceId,
        body.id
      );
      return NextResponse.json({ marked });
    }
    return NextResponse.json(
      { error: "Provide { id } or { all: true }." },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to mark notifications read.",
      },
      { status: 500 }
    );
  }
}
