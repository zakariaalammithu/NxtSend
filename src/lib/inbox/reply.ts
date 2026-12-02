/**
 * Inbox reply service — the one real send path behind
 * POST /api/inbox/conversations/[id]/reply.
 *
 * Guarantees (brief §6):
 *  - The recipient and body are validated server-side; the recipient is
 *    always the conversation's contact, never client-supplied.
 *  - A message row is created BEFORE the provider call, keyed by the
 *    client's idempotency key. Retrying with the same key re-uses that
 *    row: a reply that already reached a terminal state (sent /
 *    simulated) is returned as-is and never sent twice; a failed attempt
 *    is re-sent by updating the same row.
 *  - The row's final status is exactly the email adapter's outcome:
 *    `sent` only with a provider message ID, `simulated` in demo mode
 *    (labelled, never "delivered"), `suppressed` when the workspace
 *    suppression list refuses the recipient (the adapter enforces the
 *    check before any provider call and fails closed), `failed` with
 *    the provider's error text otherwise.
 *  - LinkedIn conversations dispatch through the injected
 *    LinkedInProviderAdapter (LNK-04, same pattern as the executor
 *    in src/lib/executor/core.ts): the adapter's state is checked
 *    FIRST — a provider that is not "connected", or that cannot do
 *    `linkedin_message`, or a reply with no sender account, is
 *    BLOCKED with `linkedin_unavailable` (HTTP 422), never silently
 *    skipped and never sent. With the NotConfigured adapter (the
 *    only implementation in this build) every LinkedIn reply is
 *    refused that way; a future connected adapter sends for real
 *    through the same path, with the attempt row persisted first
 *    under the idempotency key exactly like email.
 *
 * The service is storage/provider-agnostic (repository + adapters are
 * injected) so the whole flow is unit-testable with fakes.
 */

import type {
  EmailAttachment,
  EmailProviderAdapter,
  SendEmailResult,
} from "@/lib/email/types";
import {
  createLinkedInAdapter,
  type LinkedInActionResult,
  type LinkedInProviderAdapter,
} from "@/lib/linkedin";
import { getEmailReplyTo } from "@/lib/email/state";
import {
  deriveReplySubject,
  isValidEmailAddress,
  type InboxConversation,
  type InboxMessage,
  type InboxRepository,
} from "@/lib/data/inbox";

export type ReplyFailureCode =
  | "not_found"
  | "empty_content"
  | "missing_idempotency_key"
  | "invalid_recipient"
  | "linkedin_unavailable"
  | "suppressed"
  | "not_configured"
  | "provider_error";

export type ReplyOutcome =
  | {
      ok: true;
      duplicate: boolean;
      message: InboxMessage;
      providerResult: SendEmailResult | LinkedInActionResult | null;
    }
  | {
      ok: false;
      code: ReplyFailureCode;
      error: string;
      /** The persisted attempt row, when one exists (failed/suppressed). */
      message: InboxMessage | null;
      providerResult: SendEmailResult | LinkedInActionResult | null;
    };

/**
 * A voice note attached to a reply (P6 Stage C). `path` is what gets
 * STORED on the message row: a private-bucket storage path in live
 * mode, or a `data:` URL in Demo Mode. `attachment` is the byte
 * payload handed to the email adapter for THIS send — the storage
 * path alone is never emailed; the route resolves live paths to
 * bytes server-side before calling the service.
 */
export interface ReplyVoiceNote {
  path: string;
  durationSec?: number | null;
  language?: string | null;
  transcript?: string | null;
  attachment?: EmailAttachment;
}

export interface SendReplyArgs {
  workspaceId: string;
  conversationId: string;
  content: string;
  subject?: string;
  idempotencyKey: string;
  voiceNote?: ReplyVoiceNote;
  /**
   * connected_accounts.id of the LinkedIn account the reply sends
   * from (LNK-04). The inbox thread carries no sender account, so
   * the caller supplies it; without one a LinkedIn reply is BLOCKED
   * (same as the executor's no-sender-account hold), never sent.
   */
  linkedinAccountId?: string | null;
  /**
   * Called after a terminal `sent` / `simulated` outcome with the
   * final message row. Used by the Zapier integration to emit
   * `conversation.reply_created` (and by the dashboard reply
   * route). Never called on failure, and never for a duplicate
   * replay (the original send already emitted). A throwing
   * callback is swallowed — emission must never break the reply.
   */
  onTerminalSent?: (message: InboxMessage) => Promise<void> | void;
}

const TERMINAL_OK = new Set(["sent", "simulated"]);

/**
 * The LinkedIn half of sendInboxReply (LNK-04): reached only after
 * the blocked checks pass — connected adapter, `linkedin_message`
 * capability, sender account supplied. Mirrors the email flow: the
 * attempt row is persisted FIRST under the idempotency key (a retry
 * with the same key re-uses it and can never send twice), then the
 * adapter dispatches, and the row ends in exactly the provider's
 * outcome (`sent` only with a provider message ID, `failed` with the
 * provider's error text otherwise). A voice note's audio never goes
 * over LinkedIn — only its transcript text is sent.
 */
async function sendLinkedInReply(deps: {
  repo: InboxRepository;
  linkedinAdapter: LinkedInProviderAdapter;
  args: SendReplyArgs;
  conversation: InboxConversation;
  storedContent: string;
  linkedinAccountId: string;
}): Promise<ReplyOutcome> {
  const { repo, linkedinAdapter, args, conversation, storedContent, linkedinAccountId } =
    deps;
  const isDemo = repo.mode === "demo";

  let attempt = await repo.findMessageByIdempotencyKey(
    args.workspaceId,
    args.conversationId,
    args.idempotencyKey
  );
  if (attempt && TERMINAL_OK.has(attempt.status)) {
    return { ok: true, duplicate: true, message: attempt, providerResult: null };
  }
  if (!attempt) {
    attempt = await repo.insertMessage({
      workspace_id: args.workspaceId,
      conversation_id: args.conversationId,
      lead_id: conversation.lead_id,
      channel: "linkedin",
      direction: "outbound",
      subject: null,
      content: storedContent,
      status: "queued",
      is_demo: isDemo,
      idempotency_key: args.idempotencyKey,
    });
  } else {
    attempt = await repo.updateMessage(args.workspaceId, attempt.id, {
      status: "queued",
      error: null,
      content: storedContent,
    });
  }

  const result = await linkedinAdapter.sendMessage({
    accountId: linkedinAccountId,
    leadId: conversation.lead_id ?? "",
    leadLinkedInUrl: null,
    body: storedContent,
  });

  const now = new Date().toISOString();
  if (result.ok) {
    const updated = await repo.updateMessage(args.workspaceId, attempt.id, {
      status: "sent",
      provider: linkedinAdapter.provider,
      provider_message_id: result.providerMessageId,
      error: null,
      sent_at: now,
    });
    await repo.touchConversation(args.workspaceId, args.conversationId, now);
    try {
      await args.onTerminalSent?.(updated);
    } catch (err) {
      console.error("[NxtSend] onTerminalSent callback failed (reply unaffected):", err);
    }
    return { ok: true, duplicate: false, message: updated, providerResult: result };
  }
  const updated = await repo.updateMessage(args.workspaceId, attempt.id, {
    status: "failed",
    provider: linkedinAdapter.provider,
    error: result.message,
  });
  return {
    ok: false,
    code: "provider_error",
    error: result.message,
    message: updated,
    providerResult: result,
  };
}

export async function sendInboxReply(
  deps: {
    repo: InboxRepository;
    adapter: EmailProviderAdapter;
    /**
     * LNK-04: the LinkedIn provider adapter LinkedIn replies
     * dispatch through (same pattern as the executor in
     * src/lib/executor/core.ts). Defaults to
     * createLinkedInAdapter() — the NotConfigured implementation in
     * this build, so every LinkedIn reply is BLOCKED, never sent.
     * Tests inject a fake connected adapter.
     */
    linkedinAdapter?: LinkedInProviderAdapter;
  },
  args: SendReplyArgs
): Promise<ReplyOutcome> {
  const { repo, adapter } = deps;
  const linkedinAdapter = deps.linkedinAdapter ?? createLinkedInAdapter();
  const content = (args.content ?? "").trim();

  if (!args.idempotencyKey || !args.idempotencyKey.trim()) {
    return {
      ok: false,
      code: "missing_idempotency_key",
      error: "An idempotency key is required so a retry can never send a reply twice.",
      message: null,
      providerResult: null,
    };
  }
  // A reply may be voice-only: empty text is acceptable when a voice
  // note is attached (its transcript, when present, is the stored
  // body so the thread still reads sensibly).
  if (!content && !args.voiceNote) {
    return {
      ok: false,
      code: "empty_content",
      error: "Reply content must not be empty.",
      message: null,
      providerResult: null,
    };
  }
  const storedContent = content || (args.voiceNote?.transcript ?? "").trim();

  const thread = await repo.getThread(args.workspaceId, args.conversationId);
  if (!thread) {
    return {
      ok: false,
      code: "not_found",
      error: "Conversation not found in this workspace.",
      message: null,
      providerResult: null,
    };
  }
  const { conversation } = thread;

  if (conversation.channel === "linkedin") {
    // LNK-04: LinkedIn replies go through the injected adapter's
    // blocked-state path — the same order as the executor (blocked
    // check first, capability second, sender account third). No
    // branch here ever sends without a connected adapter, a
    // `linkedin_message` capability, and a sender account, and no
    // branch silently skips: every refusal is an explicit
    // `linkedin_unavailable` (HTTP 422 at the route).
    const state = linkedinAdapter.getState();
    if (state !== "connected") {
      return {
        ok: false,
        code: "linkedin_unavailable",
        error:
          "LinkedIn replies require an authorized LinkedIn integration. None is connected, so this reply was not sent.",
        message: null,
        providerResult: null,
      };
    }
    if (!linkedinAdapter.getCapabilities().linkedin_message) {
      return {
        ok: false,
        code: "linkedin_unavailable",
        error:
          "The connected LinkedIn provider does not support sending messages, so this reply was not sent.",
        message: null,
        providerResult: null,
      };
    }
    const linkedinAccountId = (args.linkedinAccountId ?? "").trim();
    if (!linkedinAccountId) {
      return {
        ok: false,
        code: "linkedin_unavailable",
        error:
          "No LinkedIn sending account was supplied for this reply, so it was not sent.",
        message: null,
        providerResult: null,
      };
    }
    return sendLinkedInReply({
      repo,
      linkedinAdapter,
      args,
      conversation,
      storedContent,
      linkedinAccountId,
    });
  }

  const recipient = (conversation.contact_email ?? "").trim().toLowerCase();
  if (!isValidEmailAddress(recipient)) {
    return {
      ok: false,
      code: "invalid_recipient",
      error: `The conversation contact has no valid email address (got "${conversation.contact_email || "empty"}"). Reply was not sent.`,
      message: null,
      providerResult: null,
    };
  }

  const subject =
    (args.subject ?? "").trim() || deriveReplySubject(conversation);
  const isDemo = repo.mode === "demo";

  // Idempotency: an existing attempt row decides what happens next.
  let attempt = await repo.findMessageByIdempotencyKey(
    args.workspaceId,
    args.conversationId,
    args.idempotencyKey
  );
  if (attempt && TERMINAL_OK.has(attempt.status)) {
    return { ok: true, duplicate: true, message: attempt, providerResult: null };
  }
  const voiceFields = args.voiceNote
    ? {
        voice_note_path: args.voiceNote.path,
        voice_note_duration_sec: args.voiceNote.durationSec ?? null,
        voice_note_language: args.voiceNote.language ?? null,
        transcript: args.voiceNote.transcript ?? null,
      }
    : {};
  if (!attempt) {
    attempt = await repo.insertMessage({
      workspace_id: args.workspaceId,
      conversation_id: args.conversationId,
      lead_id: conversation.lead_id,
      channel: "email",
      direction: "outbound",
      subject,
      content: storedContent,
      status: "queued",
      is_demo: isDemo,
      idempotency_key: args.idempotencyKey,
      ...voiceFields,
    });
  } else {
    // Retry of a failed/suppressed/queued attempt: same row, fresh try.
    attempt = await repo.updateMessage(args.workspaceId, attempt.id, {
      status: "queued",
      error: null,
      content: storedContent,
      subject,
      ...voiceFields,
    });
  }

  const result = await adapter.sendEmail({
    workspaceId: args.workspaceId,
    to: recipient,
    subject,
    // A voice-only reply still needs a text body for the email itself;
    // the note explains the attachment in plain words.
    text:
      content ||
      (args.voiceNote
        ? "This reply is a voice note — please listen to the attached audio file."
        : storedContent),
    // Reply routing (P5 Stage C): EMAIL_REPLY_TO when set, so a reply
    // to this reply also lands on the receiving domain / Inbox.
    replyTo: getEmailReplyTo(),
    leadId: conversation.lead_id,
    attachments: args.voiceNote?.attachment
      ? [args.voiceNote.attachment]
      : undefined,
  });

  const now = new Date().toISOString();
  let updated: InboxMessage;
  const notifySent = async (message: InboxMessage): Promise<void> => {
    try {
      await args.onTerminalSent?.(message);
    } catch (err) {
      console.error("[NxtSend] onTerminalSent callback failed (reply unaffected):", err);
    }
  };
  switch (result.status) {
    case "sent":
      updated = await repo.updateMessage(args.workspaceId, attempt.id, {
        status: "sent",
        provider: result.provider,
        provider_message_id: result.providerMessageId,
        error: null,
        sent_at: now,
      });
      await repo.touchConversation(args.workspaceId, args.conversationId, now);
      await notifySent(updated);
      return { ok: true, duplicate: false, message: updated, providerResult: result };
    case "simulated":
      updated = await repo.updateMessage(args.workspaceId, attempt.id, {
        status: "simulated",
        provider: result.provider,
        provider_message_id: null,
        error: null,
        sent_at: now,
      });
      await repo.touchConversation(args.workspaceId, args.conversationId, now);
      await notifySent(updated);
      return { ok: true, duplicate: false, message: updated, providerResult: result };
    case "suppressed":
      updated = await repo.updateMessage(args.workspaceId, attempt.id, {
        status: "suppressed",
        provider: result.provider,
        error: result.message,
      });
      return {
        ok: false,
        code: "suppressed",
        error: result.message,
        message: updated,
        providerResult: result,
      };
    case "not_configured":
      updated = await repo.updateMessage(args.workspaceId, attempt.id, {
        status: "failed",
        provider: result.provider,
        error: result.message,
      });
      return {
        ok: false,
        code: "not_configured",
        error: result.message,
        message: updated,
        providerResult: result,
      };
    default:
      updated = await repo.updateMessage(args.workspaceId, attempt.id, {
        status: "failed",
        provider: result.provider,
        error: result.message,
      });
      return {
        ok: false,
        code: "provider_error",
        error: result.message,
        message: updated,
        providerResult: result,
      };
  }
}
