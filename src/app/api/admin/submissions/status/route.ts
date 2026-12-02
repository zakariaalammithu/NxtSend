import { NextRequest, NextResponse } from "next/server";
import {
  recordAdminAudit,
  resolveAdminGate,
  setSubmissionStatus,
} from "@/lib/admin/platform-server";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { submissionStatusSchema } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/submissions/status  { id, status: "read" | "unread" }
 * Triage for Admin → Submissions. Same admin gate as the list route.
 */
export async function POST(request: NextRequest) {
  const gate = await resolveAdminGate();
  if ("response" in gate) return gate.response;

  // SEC-07: `{id, status}` is validated before the update — a
  // missing id or any status other than read/unread is 400, and the
  // 256 KiB cap applies.
  const parsedBody = await readValidatedJsonBody(request, submissionStatusSchema);
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;

  const updated = await setSubmissionStatus(
    gate.mode,
    body.id,
    // The shim's z.enum widens to `string`; the schema already
    // proved this is "read" | "unread", so the narrowing is safe.
    body.status as "read" | "unread"
  );
  if (!updated) {
    return NextResponse.json({ error: "Submission not found" }, { status: 404 });
  }

  await recordAdminAudit({
    mode: gate.mode,
    actorId: gate.caller?.id ?? null,
    actorEmail: gate.caller?.email ?? "demo-admin",
    action: body.status === "read" ? "SUBMISSION_READ" : "SUBMISSION_UNREAD",
    resource: `submission:${body.id}`,
    details: `Marked submission ${body.id} as ${body.status}`,
  });

  return NextResponse.json({ ok: true });
}

export async function GET() {
  return NextResponse.json({ error: "Method not allowed" }, { status: 405 });
}
