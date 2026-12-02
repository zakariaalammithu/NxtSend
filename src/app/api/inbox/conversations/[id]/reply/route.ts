import { NextResponse } from "next/server";
import { resolveInboxContext } from "@/lib/server/inbox";
import { createAdminClient } from "@/lib/supabase/server";
import { readValidatedJsonBody } from "@/lib/validation/helpers";
import { inboxReplySchema } from "@/lib/validation/schemas";
import {
  ResendEmailAdapter,
  createConversationRoutingAdapter,
  type EmailProviderAdapter,
} from "@/lib/email";
import { sendInboxReply, type ReplyFailureCode, type ReplyVoiceNote } from "@/lib/inbox/reply";
import { createLinkedInAdapter } from "@/lib/linkedin";
import { emitPlatformEvent } from "@/lib/integrations/rest/emit";
import {
  createPlatformStore,
  getDemoPlatformStore,
} from "@/lib/integrations/rest/outbox";
import {
  audioDataUrl,
  buildVoiceAttachment,
} from "@/lib/voice/attachments";
import {
  downloadVoiceNoteAsAttachment,
  isWorkspaceVoicePath,
} from "@/lib/voice/storage";

export const dynamic = "force-dynamic";

const FAILURE_STATUS: Record<ReplyFailureCode, number> = {
  not_found: 404,
  empty_content: 400,
  missing_idempotency_key: 400,
  invalid_recipient: 400,
  linkedin_unavailable: 422,
  suppressed: 422,
  not_configured: 503,
  provider_error: 502,
};

/**
 * POST /api/inbox/conversations/[id]/reply
 * Body: { content?: string, subject?: string, idempotencyKey: string, voiceNote?: {...} }
 * (content may be empty for a voice-only reply; see inboxReplySchema
 * and sendInboxReply — the 16 MiB body cap exists because a voice
 * note can ride inline as base64 audio.) LinkedIn conversations
 * dispatch through the injected LinkedIn adapter (LNK-04): with the
 * NotConfigured adapter they are refused with `linkedin_unavailable`
 * (HTTP 422) — no authorized LinkedIn provider exists.
 *
 * The real reply send path (see src/lib/inbox/reply.ts): the attempt is
 * persisted first under the idempotency key, then sent through the
 * email adapter — which checks the workspace suppression list before
 * any provider call — and the row ends in exactly the provider's
 * outcome (`sent` only with a provider message ID; `simulated` in Demo
 * Mode, never "delivered"). Retrying with the same idempotency key
 * re-uses the row and can never send twice. LinkedIn conversations
 * dispatch through the LinkedIn adapter and are refused with
 * `linkedin_unavailable` while no authorized provider is connected.
 */
export async function POST(
  req: Request,
  { params }: { params: { id: string } }
) {
  const ctx = await resolveInboxContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  // SEC-07: the body is validated before the reply is built —
  // idempotencyKey is required, content may be empty only with a
  // voice note, and the voice-note fields are type-checked. The
  // 16 MiB cap (not the default 256 KiB) exists because inline
  // base64 audio is legitimately large here.
  const parsedBody = await readValidatedJsonBody(req, inboxReplySchema, {
    maxBytes: 16 * 1024 * 1024,
  });
  if (!parsedBody.ok) return parsedBody.response;
  const body = parsedBody.data;

  // Voice note (P6 Stage C): the client sends either inline audio
  // (Demo Mode — stored as a data: URL, nothing leaves the browser
  // beyond this simulated send) or a storage path it obtained from
  // /api/voice/upload (live mode — the server downloads the bytes
  // here so the attachment is real). A path outside the caller's
  // workspace is refused outright.
  let voiceNote: ReplyVoiceNote | undefined;
  if (body.voiceNote) {
    const vn = body.voiceNote;
    const durationSec =
      typeof vn.durationSec === "number" ? Math.max(0, Math.round(vn.durationSec)) : null;
    const language = vn.language ?? null;
    const transcript = vn.transcript ?? null;
    if (typeof vn.path === "string" && vn.path) {
      if (!isWorkspaceVoicePath(ctx.workspaceId, vn.path)) {
        return NextResponse.json(
          { error: "That voice note does not belong to your workspace." },
          { status: 403 }
        );
      }
      const admin = createAdminClient();
      const attachment = admin
        ? await downloadVoiceNoteAsAttachment(admin, vn.path)
        : null;
      if (!attachment) {
        return NextResponse.json(
          { error: "The voice note could not be loaded from storage, so the reply was not sent." },
          { status: 502 }
        );
      }
      voiceNote = { path: vn.path, durationSec, language, transcript, attachment };
    } else if (
      typeof vn.dataBase64 === "string" &&
      typeof vn.contentType === "string"
    ) {
      const built = buildVoiceAttachment({
        contentType: vn.contentType,
        contentBase64: vn.dataBase64,
        filename: vn.filename,
      });
      if (!built.ok) {
        return NextResponse.json({ error: built.error }, { status: 400 });
      }
      voiceNote = {
        path: audioDataUrl(vn.contentType, vn.dataBase64),
        durationSec,
        language,
        transcript,
        attachment: built.attachment,
      };
    }
  }

  // The inbox owns its message rows (idempotency), so the adapter must
  // not write a second bookkeeping row for the same send.
  // Live mode (P5 Stage G): replies route through the conversation's
  // sending account — when that account (or the workspace's single
  // active OAuth mailbox) is a Gmail / Outlook mailbox, the reply is
  // sent from that mailbox; otherwise Resend, exactly as before.
  // Demo Mode keeps the plain Resend adapter (its demo branch yields
  // the labelled simulated outcome).
  let adapter: EmailProviderAdapter = new ResendEmailAdapter({
    skipMessageRecord: true,
  });
  if (ctx.mode !== "demo") {
    const admin = createAdminClient();
    if (admin) {
      adapter = createConversationRoutingAdapter(admin, params.id);
    }
  }

  const outcome = await sendInboxReply(
    { repo: ctx.repo, adapter, linkedinAdapter: createLinkedInAdapter() },
    {
      workspaceId: ctx.workspaceId,
      conversationId: params.id,
      content: body.content ?? "",
      subject: body.subject,
      idempotencyKey: body.idempotencyKey,
      voiceNote,
      // `conversation.reply_created`: emitted server-side (fans out to Zapier + n8n)
      // after a terminal sent/simulated outcome (never on failure
      // or duplicate replay). Best-effort — emission never breaks
      // the reply.
      onTerminalSent: async (message) => {
        const admin = createAdminClient();
        const store = admin
          ? createPlatformStore(admin, "zapier")
          : getDemoPlatformStore();
        await emitPlatformEvent({ store }, "conversation.reply_created", ctx.workspaceId, {
          source: "dashboard",
          conversationId: params.id,
          messageId: message.id,
          duplicate: false,
        });
      },
    }
  );

  if (outcome.ok) {
    return NextResponse.json(
      { message: outcome.message, duplicate: outcome.duplicate },
      { status: 201 }
    );
  }
  return NextResponse.json(
    { error: outcome.error, code: outcome.code, message: outcome.message },
    { status: FAILURE_STATUS[outcome.code] }
  );
}
