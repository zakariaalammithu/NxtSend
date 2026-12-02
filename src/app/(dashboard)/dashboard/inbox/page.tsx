"use client";

import * as React from "react";
import {
  MessageSquare,
  Search,
  Linkedin,
  Mail,
  Send,
  Check,
  CheckCheck,
  RefreshCw,
  AlertTriangle,
  ArrowLeft,
  Loader2,
  RotateCcw,
  Sparkles,
  Clock,
  ChevronDown,
  ChevronUp,
  CalendarClock,
} from "lucide-react";
import { DemoBanner, Badge } from "@/components/ui";
import { formatDate, generateId } from "@/lib/utils";
import { getInboxRepository, DEMO_USER_ID } from "@/lib/data";
import { createClient } from "@/lib/supabase/client";
import {
  deriveReplySubject,
  type ConversationSummary,
  type InboxConversation,
  type InboxMessage,
} from "@/lib/data/inbox";
import {
  getPromptSnippetsRepository,
  getScheduledRepliesRepository,
  resolveWorkspaceId,
  type PromptSnippet,
  type ScheduledReply,
} from "@/lib/data";
import type { ProviderState } from "@/lib/env";
import EmailContentHints from "@/components/dashboard/EmailContentHints";
import {
  VoiceComposer,
  useVoiceLanguage,
  type ComposerVoiceNote,
} from "@/components/dashboard/voice/VoiceComposer";
import { VoiceNotePlayer } from "@/components/dashboard/voice/VoiceNotePlayer";
import { isDataUrl, parseDataUrl } from "@/lib/voice/attachments";

const PAGE_SIZE = 25;

type ChannelFilter = "all" | "unread" | "linkedin" | "email";

interface ListResponse {
  mode: "demo" | "supabase";
  emailState: ProviderState;
  conversations: ConversationSummary[];
  total: number;
  unreadCount: number;
}

interface ThreadResponse {
  mode: "demo" | "supabase";
  emailState: ProviderState;
  conversation: InboxConversation;
  messages: InboxMessage[];
  /** Full message count (WF-11): messages holds one page only. */
  total?: number;
  unreadCount: number;
}

interface DraftResponse {
  state?: string;
  provider?: string | null;
  draft?: string | null;
  aiGenerated?: boolean;
  message?: string;
  error?: string;
}

type ComposerNoteTone = "simulated" | "ai" | "error" | "info";

function announceUnreadChanged() {
  window.dispatchEvent(new Event("nxtsend:inbox-unread-changed"));
}

/**
 * WF-22: full timestamp with the viewer's timezone, e.g.
 * "2 Dec 2026, 15:04 GMT+6". Used in title attributes (hover) and in
 * the message detail line, so a time is never shown without its
 * timezone. Falls back to the raw string when unparseable.
 */
function formatDateTimeTz(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZoneName: "short",
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(d);
  } catch {
    return "";
  }
}

/** Honest, state-derived copy for the email provider banner. */
function emailBannerText(state: ProviderState | null): string {
  switch (state) {
    case "connected":
      return "Resend connected. Replies are sent through Resend and shown as Sent only with a provider message ID; delivery arrives via webhook.";
    case "not_connected":
      return "Resend is not configured (RESEND_API_KEY / EMAIL_FROM missing). Replies cannot be sent — see SETUP.md §6.";
    case "configuration_required":
      return "Resend is partially configured. Both RESEND_API_KEY and EMAIL_FROM are required before replies can be sent.";
    case "error":
      return "The email provider reported a configuration error. Replies cannot be sent.";
    case "demo":
    default:
      return "Demo Mode: replies go through the real send path but the provider simulates them — they are labelled Simulated and nothing is actually sent.";
  }
}

export default function InboxPage() {
  const [summaries, setSummaries] = React.useState<ConversationSummary[]>([]);
  const [total, setTotal] = React.useState(0);
  const [listLoading, setListLoading] = React.useState(true);
  const [listError, setListError] = React.useState<string | null>(null);
  const [emailState, setEmailState] = React.useState<ProviderState | null>(null);

  const [searchQuery, setSearchQuery] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [channelFilter, setChannelFilter] = React.useState<ChannelFilter>("all");

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [thread, setThread] = React.useState<ThreadResponse | null>(null);
  // WF-11: server-side thread paging. The route returns up to 500
  // messages (oldest first) plus the exact total; a thread longer
  // than that loads its NEWEST window instead, and "Load older"
  // pages backwards through the thread. `threadOffset` is the
  // offset of the oldest loaded message (0 = whole thread loaded).
  const THREAD_WINDOW = 50;
  const [threadShown, setThreadShown] = React.useState(THREAD_WINDOW);
  const [threadOffset, setThreadOffset] = React.useState(0);
  const [threadLoadingOlder, setThreadLoadingOlder] = React.useState(false);
  const [threadLoading, setThreadLoading] = React.useState(false);
  const [threadError, setThreadError] = React.useState<string | null>(null);

  const [replyText, setReplyText] = React.useState("");
  // WF-12: draft autosave state. A draft is only autosaved once it has
  // been restored for the open conversation, so opening a thread can
  // never wipe a stored draft with the empty composer.
  const [draftStatus, setDraftStatus] = React.useState<string | null>(null);
  const draftRestoredRef = React.useRef<Set<string>>(new Set());
  const [voiceLanguage, setVoiceLanguage] = useVoiceLanguage();
  const [voiceNote, setVoiceNote] = React.useState<ComposerVoiceNote | null>(null);
  const [subject, setSubject] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [retryingId, setRetryingId] = React.useState<string | null>(null);
  const [sendError, setSendError] = React.useState<string | null>(null);

  // Co-pilot (b) + scheduled replies (c): snippet library, AI reply
  // drafts and the workspace's queued replies, all workspace-scoped.
  const snippetsRepo = React.useMemo(() => getPromptSnippetsRepository(), []);
  const scheduledRepo = React.useMemo(() => getScheduledRepliesRepository(), []);
  // WF-12: draft persistence through the inbox repository — demo mode
  // persists to the local demo store, live mode to inbox_drafts.
  const inboxRepo = React.useMemo(() => getInboxRepository(), []);
  const [workspaceId, setWorkspaceId] = React.useState<string | null>(null);
  const [snippets, setSnippets] = React.useState<PromptSnippet[]>([]);
  const [snippetPickerOpen, setSnippetPickerOpen] = React.useState(false);
  const [drafting, setDrafting] = React.useState(false);
  const [draftNote, setDraftNote] = React.useState<{
    tone: ComposerNoteTone;
    text: string;
  } | null>(null);
  const [scheduleAt, setScheduleAt] = React.useState("");
  const [scheduling, setScheduling] = React.useState(false);
  const [scheduleNote, setScheduleNote] = React.useState<{
    tone: ComposerNoteTone;
    text: string;
  } | null>(null);
  const [scheduled, setScheduled] = React.useState<ScheduledReply[]>([]);
  const [showScheduled, setShowScheduled] = React.useState(false);
  const [cancellingId, setCancellingId] = React.useState<string | null>(null);
  const isDemoMode = snippetsRepo.mode === "demo";
  // WF-12: drafts are per-user (inbox_drafts PK includes user_id).
  const [userId, setUserId] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (isDemoMode) {
      setUserId(DEMO_USER_ID);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const { data } = (await supabase?.auth.getUser()) ?? { data: { user: null } };
        if (!cancelled) setUserId(data.user?.id ?? null);
      } catch {
        if (!cancelled) setUserId(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isDemoMode]);
  // One idempotency key per unsent draft, per conversation: a retry of
  // the same draft re-uses the key, so the server can never send twice.
  const draftKeys = React.useRef<Record<string, string>>({});
  const messagesEndRef = React.useRef<HTMLDivElement | null>(null);
  const autoSelected = React.useRef(false);

  React.useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery), 300);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const loadList = React.useCallback(
    async (append: boolean) => {
      setListLoading(true);
      if (!append) setListError(null);
      try {
        const params = new URLSearchParams();
        if (debouncedSearch) params.set("search", debouncedSearch);
        if (channelFilter === "email" || channelFilter === "linkedin") {
          params.set("channel", channelFilter);
        }
        if (channelFilter === "unread") params.set("unread", "1");
        params.set("limit", String(PAGE_SIZE));
        params.set("offset", String(append ? summaries.length : 0));
        const res = await fetch(`/api/inbox/conversations?${params.toString()}`);
        const data = (await res.json()) as ListResponse & { error?: string };
        if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
        setEmailState(data.emailState);
        setTotal(data.total);
        setSummaries((prev) =>
          append ? [...prev, ...data.conversations] : data.conversations
        );
        return data;
      } catch (err) {
        setListError(
          err instanceof Error ? err.message : "Failed to load conversations."
        );
        return null;
      } finally {
        setListLoading(false);
      }
    },
    [debouncedSearch, channelFilter, summaries.length]
  );

  React.useEffect(() => {
    loadList(false);
  }, [debouncedSearch, channelFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const openConversation = React.useCallback(async (id: string) => {
    setSelectedId(id);
    setThreadLoading(true);
    setThreadError(null);
    setSendError(null);
    setThreadShown(THREAD_WINDOW);
    setDraftStatus(null);
    draftRestoredRef.current.delete(id);
    try {
      const res = await fetch(`/api/inbox/conversations/${id}`);
      const data = (await res.json()) as ThreadResponse & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      // WF-11: a thread longer than the route's 500-message page
      // loads its NEWEST window instead (oldest-first paging means
      // the first page holds the oldest messages, not the latest).
      if ((data.total ?? data.messages.length) > data.messages.length) {
        const total = data.total ?? data.messages.length;
        const offset = Math.max(0, total - THREAD_WINDOW);
        const tailRes = await fetch(
          `/api/inbox/conversations/${id}?limit=${THREAD_WINDOW}&offset=${offset}`
        );
        const tail = (await tailRes.json()) as ThreadResponse & {
          error?: string;
        };
        if (!tailRes.ok) throw new Error(tail.error ?? `Request failed (${tailRes.status})`);
        setThread(tail);
        setThreadOffset(offset);
      } else {
        setThread(data);
        setThreadOffset(0);
      }
      setSubject(deriveReplySubject(data.conversation));
      setReplyText("");
      setVoiceNote(null);
      // Opening marks the thread read server-side; mirror that locally.
      setSummaries((prev) =>
        prev.map((s) =>
          s.id === id ? { ...s, unread: false, unread_count: 0 } : s
        )
      );
      announceUnreadChanged();
    } catch (err) {
      setThreadError(
        err instanceof Error ? err.message : "Failed to load this conversation."
      );
    } finally {
      setThreadLoading(false);
    }
  }, []);

  // WF-12: restore the saved draft for the open conversation. Runs
  // after openConversation clears the composer, so the stored draft
  // is what the user sees — never an empty composer over a draft.
  React.useEffect(() => {
    if (!selectedId || !workspaceId || !userId) return;
    if (draftRestoredRef.current.has(selectedId)) return;
    let cancelled = false;
    (async () => {
      try {
        const draft = await inboxRepo.getDraft(workspaceId, selectedId, userId);
        if (cancelled) return;
        draftRestoredRef.current.add(selectedId);
        if (draft) {
          setReplyText(draft);
          setDraftStatus("Draft restored");
        }
      } catch {
        // Drafts are a convenience — a failed restore must not block
        // the conversation. Mark restored so we do not retry in a loop.
        draftRestoredRef.current.add(selectedId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, workspaceId, userId, inboxRepo]);

  // WF-12: autosave the composer draft, debounced. Skipped until the
  // stored draft has been restored for this conversation.
  React.useEffect(() => {
    if (!selectedId || !workspaceId || !userId) return;
    if (!draftRestoredRef.current.has(selectedId)) return;
    const t = setTimeout(async () => {
      try {
        if (replyText.trim()) {
          await inboxRepo.saveDraft(workspaceId, selectedId, userId, replyText);
          setDraftStatus("Draft saved");
        } else {
          await inboxRepo.deleteDraft(workspaceId, selectedId, userId);
          setDraftStatus(null);
        }
      } catch {
        setDraftStatus("Draft could not be saved");
      }
    }, 600);
    return () => clearTimeout(t);
  }, [replyText, selectedId, workspaceId, userId, inboxRepo]);

  // Auto-open on first load: a ?conversation= deep link (reply
  // notifications, Stage D) wins; otherwise the most recent thread
  // (desktop flow).
  React.useEffect(() => {
    if (autoSelected.current || summaries.length === 0 || selectedId) return;
    autoSelected.current = true;
    const linked = new URLSearchParams(window.location.search).get(
      "conversation"
    );
    openConversation(linked || summaries[0].id);
  }, [summaries, selectedId, openConversation]);

  React.useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ block: "end" });
  }, [thread?.messages.length]);

  // WF-11: load older messages — server-side while older pages
  // exist (threadOffset > 0), then locally over the loaded page.
  const loadOlderMessages = React.useCallback(async () => {
    if (!thread || !selectedId) return;
    if (threadOffset <= 0) {
      setThreadShown((n) => n + THREAD_WINDOW);
      return;
    }
    setThreadLoadingOlder(true);
    try {
      const offset = Math.max(0, threadOffset - THREAD_WINDOW);
      const res = await fetch(
        `/api/inbox/conversations/${selectedId}?limit=${THREAD_WINDOW}&offset=${offset}`
      );
      const data = (await res.json()) as ThreadResponse & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      setThread((prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.messages.map((m) => m.id));
        return {
          ...prev,
          messages: [
            ...data.messages.filter((m) => !seen.has(m.id)),
            ...prev.messages,
          ],
          total: data.total ?? prev.total,
        };
      });
      setThreadOffset(offset);
      setThreadShown((n) => n + THREAD_WINDOW);
    } catch (err) {
      setThreadError(
        err instanceof Error ? err.message : "Failed to load older messages."
      );
    } finally {
      setThreadLoadingOlder(false);
    }
  }, [thread, selectedId, threadOffset]);

  const upsertMessage = React.useCallback((message: InboxMessage) => {
    setThread((prev) => {
      if (!prev) return prev;
      const exists = prev.messages.some((m) => m.id === message.id);
      return {
        ...prev,
        messages: exists
          ? prev.messages.map((m) => (m.id === message.id ? message : m))
          : [...prev.messages, message],
      };
    });
    setSummaries((prev) =>
      prev.map((s) =>
        s.id === message.conversation_id
          ? {
              ...s,
              last_message_preview: message.content,
              last_message_direction: message.direction,
              last_message_at: message.sent_at,
            }
          : s
      )
    );
  }, []);

  const postReply = React.useCallback(
    async (args: {
      content: string;
      subject?: string;
      idempotencyKey: string;
      voiceNote?: Record<string, unknown>;
    }) => {
      const conversationId = selectedId;
      if (!conversationId) return null;
      const res = await fetch(`/api/inbox/conversations/${conversationId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args),
      });
      const data = (await res.json()) as {
        message?: InboxMessage;
        duplicate?: boolean;
        error?: string;
      };
      return { res, data };
    },
    [selectedId]
  );

  /**
   * Snippets + upcoming scheduled replies for the workspace. In Demo
   * Mode, due rows are marked `simulated` here when the page loads:
   * demo data lives in the browser store, which the server worker
   * cannot read, so the app itself records the honest outcome —
   * simulated when due, never actually sent.
   */
  const loadComposerData = React.useCallback(async () => {
    const ws = await resolveWorkspaceId();
    if (!ws) return;
    setWorkspaceId(ws);
    try {
      const [snip, sched] = await Promise.all([
        snippetsRepo.listSnippets(ws),
        scheduledRepo.listUpcoming(ws),
      ]);
      setSnippets(snip);
      if (isDemoMode) {
        const nowIso = new Date().toISOString();
        const due = sched.filter((r) => r.scheduled_at <= nowIso);
        if (due.length > 0) {
          for (const row of due) {
            await scheduledRepo.markSimulated(row.id);
          }
          setScheduled(await scheduledRepo.listUpcoming(ws));
          setScheduleNote({
            tone: "simulated",
            text: `${due.length} scheduled ${
              due.length === 1 ? "reply" : "replies"
            } reached ${due.length === 1 ? "its" : "their"} time in Demo Mode and ${
              due.length === 1 ? "was" : "were"
            } marked simulated — nothing was actually sent.`,
          });
          return;
        }
      }
      setScheduled(sched);
    } catch {
      // Snippets / scheduled list are enhancements: a load failure
      // must not break the composer.
    }
  }, [snippetsRepo, scheduledRepo, isDemoMode]);

  React.useEffect(() => {
    loadComposerData();
  }, [loadComposerData]);

  /** Co-pilot reply draft: fills the textarea for human review — never auto-sends. */
  const handleDraftReply = async () => {
    if (!thread || drafting) return;
    const conversation = thread.conversation;
    setDrafting(true);
    setDraftNote(null);
    try {
      const inbound = [...thread.messages]
        .reverse()
        .find((m) => m.direction === "inbound");
      const firstName = conversation.contact_name.split(" ")[0] || undefined;
      const res = await fetch("/api/ai/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: "email",
          stepType: "inbox_reply",
          inboundMessage: inbound?.content,
          conversationContext: `${conversation.contact_name}${
            conversation.company ? ` at ${conversation.company}` : ""
          }`,
          lead: {
            firstName,
            company: conversation.company ?? undefined,
          },
          existingContent: replyText.trim() ? replyText : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as DraftResponse;
      if (!res.ok) {
        setDraftNote({
          tone: "error",
          text: data.error ?? `The draft request failed (HTTP ${res.status}).`,
        });
        return;
      }
      if (data.state === "not_configured") {
        setDraftNote({
          tone: "error",
          text:
            (data.message ?? "AI is not configured.") +
            " Configure a provider in the Integration Center (server-side API key required).",
        });
        return;
      }
      if (data.state === "error") {
        setDraftNote({
          tone: "error",
          text: data.message ?? "The AI provider returned an error. Nothing was generated.",
        });
        return;
      }
      if (typeof data.draft === "string" && data.draft) {
        setReplyText(data.draft);
        if (data.state === "demo" || data.aiGenerated === false) {
          setDraftNote({
            tone: "simulated",
            text:
              data.message ??
              "Demo Mode sample draft — locally templated, NOT AI-generated and NOT sent. Review it before sending.",
          });
        } else {
          setDraftNote({
            tone: "ai",
            text: `Draft generated by ${data.provider ?? "AI provider"}. Review and edit it before sending — it has not been sent.`,
          });
        }
        return;
      }
      setDraftNote({ tone: "error", text: data.message ?? "No draft was returned." });
    } catch {
      setDraftNote({
        tone: "error",
        text: "The draft request could not be reached. Nothing was generated.",
      });
    } finally {
      setDrafting(false);
    }
  };

  const insertSnippet = (snippet: PromptSnippet) => {
    setReplyText((prev) =>
      prev.trim() ? `${prev.trim()}\n\n${snippet.body}` : snippet.body
    );
    setSnippetPickerOpen(false);
  };

  /** Queues the composer text for later. Sends nothing now. */
  const handleScheduleReply = async () => {
    if (!replyText.trim() || !selectedId || !workspaceId || scheduling) return;
    if (!scheduleAt) {
      setScheduleNote({ tone: "error", text: "Pick a date and time first." });
      return;
    }
    const at = new Date(scheduleAt);
    if (Number.isNaN(at.getTime())) {
      setScheduleNote({ tone: "error", text: "That date and time is not valid." });
      return;
    }
    if (at.getTime() <= Date.now()) {
      setScheduleNote({
        tone: "error",
        text: "Pick a future date and time — a past time would be due immediately.",
      });
      return;
    }
    setScheduling(true);
    setScheduleNote(null);
    try {
      const row = await scheduledRepo.schedule(workspaceId, {
        conversation_id: selectedId,
        body: replyText.trim(),
        scheduled_at: at.toISOString(),
      });
      setScheduled((prev) =>
        [...prev, row].sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
      );
      // WF-12: the text is now a scheduled reply, not a draft.
      await inboxRepo.deleteDraft(workspaceId, selectedId, userId ?? "").catch(() => undefined);
      setDraftStatus(null);
      setReplyText("");
      setScheduleAt("");
      setScheduleNote({
        tone: "info",
        text: `Reply scheduled for ${formatDate(row.scheduled_at, "short")} — nothing was sent now. ${
          isDemoMode
            ? "Demo Mode: it will be marked simulated when due, never actually sent."
            : "It will be sent automatically when due."
        }`,
      });
    } catch (err) {
      setScheduleNote({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not schedule this reply.",
      });
    } finally {
      setScheduling(false);
    }
  };

  const handleCancelScheduled = async (id: string) => {
    if (cancellingId) return;
    setCancellingId(id);
    try {
      await scheduledRepo.cancel(id);
      setScheduled((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setScheduleNote({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not cancel the scheduled reply.",
      });
    } finally {
      setCancellingId(null);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!replyText.trim() && !voiceNote) || !selectedId || sending) return;
    setSending(true);
    setSendError(null);
    const key =
      draftKeys.current[selectedId] ??
      (draftKeys.current[selectedId] = `reply_${generateId()}`);
    try {
      const result = await postReply({
        content: replyText,
        subject,
        idempotencyKey: key,
        voiceNote: voiceNote
          ? {
              // Demo Mode carries the audio inline (stored as a data:
              // URL); live mode references the uploaded bucket path.
              ...(voiceNote.path
                ? { path: voiceNote.path }
                : {
                    dataBase64: voiceNote.dataBase64,
                    contentType: voiceNote.contentType,
                    filename: voiceNote.filename,
                  }),
              durationSec: voiceNote.durationSec,
              language: voiceNote.language,
              transcript: voiceNote.transcript,
            }
          : undefined,
      });
      if (result?.data.message) upsertMessage(result.data.message);
      if (result?.res.ok) {
        delete draftKeys.current[selectedId];
        // WF-12: sent — the draft is gone.
        if (workspaceId) {
          await inboxRepo.deleteDraft(workspaceId, selectedId, userId ?? "").catch(() => undefined);
        }
        setDraftStatus(null);
        setReplyText("");
        setVoiceNote(null);
      } else {
        setSendError(result?.data.error ?? "The reply could not be sent.");
      }
    } catch {
      setSendError("Network error — the reply was not sent. You can retry safely.");
    } finally {
      setSending(false);
    }
  };

  const handleRetry = async (message: InboxMessage) => {
    if (!message.idempotency_key || retryingId) return;
    setRetryingId(message.id);
    setSendError(null);
    try {
      // A retried voice reply re-attaches its note from the stored
      // pointer (data: URL in demo, bucket path live — the reply
      // route resolves either server-side).
      let retryVoiceNote: Record<string, unknown> | undefined;
      if (message.voice_note_path) {
        if (isDataUrl(message.voice_note_path)) {
          const parsed = parseDataUrl(message.voice_note_path);
          if (parsed) {
            retryVoiceNote = {
              dataBase64: parsed.contentBase64,
              contentType: parsed.contentType,
              durationSec: message.voice_note_duration_sec ?? undefined,
              language: message.voice_note_language ?? undefined,
              transcript: message.transcript ?? undefined,
            };
          }
        } else {
          retryVoiceNote = {
            path: message.voice_note_path,
            durationSec: message.voice_note_duration_sec ?? undefined,
            language: message.voice_note_language ?? undefined,
            transcript: message.transcript ?? undefined,
          };
        }
      }
      const result = await postReply({
        content: message.content,
        subject: message.subject ?? undefined,
        idempotencyKey: message.idempotency_key,
        voiceNote: retryVoiceNote,
      });
      if (result?.data.message) upsertMessage(result.data.message);
      if (!result?.res.ok) {
        setSendError(result?.data.error ?? "The retry failed.");
      }
    } catch {
      setSendError("Network error during retry — the reply was not sent again.");
    } finally {
      setRetryingId(null);
    }
  };

  const activeConversation = thread?.conversation ?? null;
  const isLinkedIn = activeConversation?.channel === "linkedin";

  const renderMessageStatus = (msg: InboxMessage) => {
    if (msg.direction === "inbound") {
      return <span className="capitalize">{msg.status}</span>;
    }
    switch (msg.status) {
      case "sent":
        return (
          <span
            className="inline-flex items-center gap-1 text-emerald-400"
            title={msg.provider_message_id ? `Provider ID: ${msg.provider_message_id}` : undefined}
          >
            <Check className="h-3 w-3" /> Sent
          </span>
        );
      case "delivered":
        return (
          <span className="inline-flex items-center gap-1 text-emerald-400">
            <CheckCheck className="h-3 w-3" /> Delivered
          </span>
        );
      case "simulated":
        return (
          <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-300">
            Simulated — not actually sent
          </span>
        );
      case "queued":
        return (
          <span className="inline-flex items-center gap-1 text-black-300">
            <Loader2 className="h-3 w-3 animate-spin" /> Sending…
          </span>
        );
      case "failed":
        return <span className="font-semibold text-rose-400">Failed</span>;
      case "suppressed":
        return (
          <span className="font-semibold text-rose-400">
            Blocked — recipient suppressed
          </span>
        );
      default:
        return <span className="capitalize">{msg.status}</span>;
    }
  };

  return (
    <div className="space-y-4 pb-6 h-[calc(100vh-140px)] flex flex-col">
      {/* Top Banners */}
      <div className="space-y-2 shrink-0">
        <DemoBanner feature="Unified Inbox" />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-blue-500/30 bg-blue-950/20 px-3.5 py-2 text-12 text-blue-200 flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Linkedin className="h-4 w-4 text-blue-400 shrink-0" />
              <span>
                <strong>LinkedIn:</strong> No authorized LinkedIn integration is
                connected. Conversations are read-only — replies are disabled.
              </span>
            </span>
          </div>

          <div className="rounded-xl border border-purple-500/30 bg-purple-950/20 px-3.5 py-2 text-12 text-purple-200 flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-purple-400 shrink-0" />
              <span>
                <strong>Email:</strong> {emailBannerText(emailState)}
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* Main Two-Panel Layout */}
      <div className="glass-card flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden border border-black-700/80">
        {/* Left Panel: Conversation List */}
        <div
          className={`w-full lg:w-[340px] shrink-0 border-r border-black-700/70 flex-col bg-black-900/40 ${
            selectedId ? "hidden lg:flex" : "flex"
          }`}
        >
          <div className="p-3.5 border-b border-black-700/70 space-y-2.5">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-black-400 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search conversations..."
                  className="input-field pl-9 py-2 text-12"
                />
              </div>
              <button
                type="button"
                onClick={() => loadList(false)}
                title="Refresh conversations"
                className="shrink-0 inline-flex items-center justify-center rounded-lg bg-black-800 px-2.5 text-black-300 hover:text-white transition-colors"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${listLoading ? "animate-spin" : ""}`} />
              </button>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide text-12">
              {(
                [
                  { key: "all", label: "All" },
                  { key: "unread", label: "Unread" },
                  { key: "linkedin", label: "LinkedIn" },
                  { key: "email", label: "Email" },
                ] as { key: ChannelFilter; label: string }[]
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setChannelFilter(f.key)}
                  className={`rounded-lg px-2.5 py-1 transition-colors whitespace-nowrap ${
                    channelFilter === f.key
                      ? "bg-purple-600 text-white font-medium shadow-glow-purple"
                      : "bg-black-800 text-black-400 hover:text-white"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-black-700/50">
            {listLoading && summaries.length === 0 ? (
              <div className="p-4 space-y-3" aria-label="Loading conversations">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="animate-pulse space-y-2">
                    <div className="h-3.5 w-2/3 rounded bg-black-700" />
                    <div className="h-3 w-1/2 rounded bg-black-800" />
                    <div className="h-3 w-full rounded bg-black-800" />
                  </div>
                ))}
              </div>
            ) : listError ? (
              <div className="p-8 text-center">
                <AlertTriangle className="mx-auto h-6 w-6 text-rose-400 mb-2" />
                <p className="text-12 text-rose-300">{listError}</p>
                <button
                  type="button"
                  onClick={() => loadList(false)}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-black-800 px-3 py-1.5 text-12 text-white hover:bg-black-700"
                >
                  <RotateCcw className="h-3 w-3" /> Retry
                </button>
              </div>
            ) : summaries.length === 0 ? (
              <div className="p-8 text-center text-12 text-black-400">
                {debouncedSearch || channelFilter !== "all"
                  ? "No matching conversations found"
                  : "No conversations yet. Replies to your outreach will appear here."}
              </div>
            ) : (
              <>
                {summaries.map((c) => {
                  const isSelected = c.id === selectedId;
                  return (
                    <div
                      key={c.id}
                      data-testid={`conversation-${c.id}`}
                      onClick={() => openConversation(c.id)}
                      className={`p-3.5 cursor-pointer transition-colors relative ${
                        isSelected
                          ? "bg-purple-950/30 border-l-2 border-purple-500"
                          : "hover:bg-black-800/60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-black-700 text-11 font-bold text-white">
                            {c.contact_name.charAt(0) || "?"}
                          </div>
                          <span
                            className={`text-13 truncate ${
                              c.unread ? "font-bold text-white" : "font-semibold text-black-100"
                            }`}
                          >
                            {c.contact_name}
                          </span>
                        </div>
                        <span
                          className="text-11 text-black-400 shrink-0"
                          title={formatDateTimeTz(c.last_message_at)}
                        >
                          {formatDate(c.last_message_at, "short")}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 text-11 text-black-400 mb-1.5">
                        <span>{c.company ?? ""}</span>
                        {c.company && <span>&bull;</span>}
                        <span className="flex items-center gap-1 capitalize">
                          {c.channel === "linkedin" ? (
                            <Linkedin className="h-3 w-3 text-blue-400" />
                          ) : (
                            <Mail className="h-3 w-3 text-purple-400" />
                          )}
                          {c.channel}
                        </span>
                      </div>

                      <p
                        className={`text-12 line-clamp-2 leading-relaxed ${
                          c.unread ? "text-black-100" : "text-black-300"
                        }`}
                      >
                        {c.last_message_preview}
                      </p>

                      {c.unread && (
                        <span className="absolute top-3.5 right-2 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-purple-500 px-1 text-9 font-bold text-white shadow-glow-purple">
                          {c.unread_count}
                        </span>
                      )}
                    </div>
                  );
                })}
                {summaries.length < total && (
                  <button
                    type="button"
                    onClick={() => loadList(true)}
                    disabled={listLoading}
                    className="w-full py-3 text-12 font-medium text-purple-300 hover:text-white disabled:opacity-40"
                  >
                    {listLoading ? "Loading…" : `Load more (${total - summaries.length} more)`}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right Panel: Active Message Thread */}
        <div
          className={`flex-1 flex-col min-h-0 bg-black-900/20 ${
            selectedId ? "flex" : "hidden lg:flex"
          }`}
        >
          {threadLoading && !thread ? (
            <div className="flex-1 flex items-center justify-center text-black-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : threadError ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <AlertTriangle className="h-8 w-8 text-rose-400 mb-3" />
              <p className="text-13 text-rose-300">{threadError}</p>
              {selectedId && (
                <button
                  type="button"
                  onClick={() => openConversation(selectedId)}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-black-800 px-3 py-1.5 text-12 text-white hover:bg-black-700"
                >
                  <RotateCcw className="h-3 w-3" /> Retry
                </button>
              )}
            </div>
          ) : activeConversation && thread ? (
            <>
              {/* Thread Header */}
              <div className="h-16 shrink-0 border-b border-black-700/70 px-5 flex items-center justify-between bg-black-900/60">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedId(null);
                      setThread(null);
                    }}
                    className="lg:hidden shrink-0 text-black-300 hover:text-white"
                    aria-label="Back to conversations"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-purple-600/20 text-purple-300 font-bold text-13 border border-purple-500/30">
                    {activeConversation.contact_name.charAt(0) || "?"}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-14 text-white truncate">
                        {activeConversation.contact_name}
                      </span>
                      {activeConversation.is_demo && (
                        <span className="demo-badge text-10 py-0 px-1.5">Demo Mode</span>
                      )}
                    </div>
                    <p className="text-12 text-black-400 truncate">
                      {activeConversation.company ? `${activeConversation.company} • ` : ""}
                      {activeConversation.contact_email}
                    </p>
                  </div>
                </div>

                <Badge
                  variant={activeConversation.channel === "linkedin" ? "blue" : "purple"}
                >
                  {activeConversation.channel.toUpperCase()}
                </Badge>
              </div>

              {/* Message History — newest window first (WF-11), with
                  "Showing X of Y" and a load-older control. */}
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {(() => {
                  const total = thread.total ?? thread.messages.length;
                  const shown = Math.min(threadShown, thread.messages.length);
                  if (total === 0) return null;
                  if (shown >= total) {
                    return (
                      <p className="text-12 text-black-400">
                        Showing all {total} message{total === 1 ? "" : "s"}
                      </p>
                    );
                  }
                  return (
                    <div className="flex items-center justify-between gap-3 text-12 text-black-400">
                      <span>
                        Showing {shown} of {total} messages
                      </span>
                      <button
                        type="button"
                        onClick={() => void loadOlderMessages()}
                        disabled={threadLoadingOlder}
                        className="rounded-lg bg-black-800 px-3 py-1.5 text-12 font-medium text-white hover:bg-black-700 disabled:opacity-50"
                        data-testid="load-older-messages"
                      >
                        {threadLoadingOlder
                          ? "Loading…"
                          : `Load older messages (${total - shown} more)`}
                      </button>
                    </div>
                  );
                })()}
                {thread.messages.slice(-threadShown).map((msg) => {
                  const isOutbound = msg.direction === "outbound";
                  const isFailed = msg.status === "failed" || msg.status === "suppressed";
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isOutbound ? "items-end" : "items-start"}`}
                    >
                      <div className="flex items-center gap-1.5 mb-1 text-11 text-black-400">
                        <span>
                          {isOutbound ? "You" : activeConversation.contact_name}
                        </span>
                        <span>&bull;</span>
                        <span title={formatDateTimeTz(msg.sent_at)}>
                          {formatDate(msg.sent_at, "short")}
                          {formatTimeShort(msg.sent_at)
                            ? ` · ${formatTimeShort(msg.sent_at)}`
                            : ""}
                        </span>
                        {msg.is_demo && (
                          <span className="demo-badge text-9 py-0 px-1">Demo Mode</span>
                        )}
                      </div>

                      <div
                        className={`max-w-[80%] rounded-2xl p-4 text-13 leading-relaxed whitespace-pre-wrap ${
                          isOutbound
                            ? "bg-purple-600 text-white rounded-tr-none shadow-glow-purple"
                            : "bg-black-800 text-black-100 rounded-tl-none border border-black-700"
                        }`}
                      >
                        {msg.subject && (
                          <div className="font-semibold text-12 mb-1.5 pb-1 border-b border-white/20">
                            {msg.subject}
                          </div>
                        )}
                        {msg.content && <p>{msg.content}</p>}
                        {msg.voice_note_path && (
                          <VoiceNotePlayer
                            path={msg.voice_note_path}
                            mode={thread.mode}
                            durationSec={msg.voice_note_duration_sec}
                            language={msg.voice_note_language}
                            transcript={msg.transcript}
                            onAccent={isOutbound}
                          />
                        )}
                      </div>

                      <div className="flex items-center gap-2 mt-1 text-10 text-black-500">
                        {renderMessageStatus(msg)}
                      </div>

                      {isOutbound && isFailed && (
                        <div className="mt-1.5 max-w-[80%] rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-11 text-rose-200">
                          <p>{msg.error ?? "The provider rejected this reply."}</p>
                          {msg.idempotency_key && (
                            <button
                              type="button"
                              onClick={() => handleRetry(msg)}
                              disabled={retryingId === msg.id}
                              className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-rose-600/80 px-2 py-1 font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                            >
                              {retryingId === msg.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RotateCcw className="h-3 w-3" />
                              )}
                              Retry — safe, will not send twice
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              {/* Scheduled replies (workspace-wide, upcoming only) */}
              <div className="shrink-0 border-t border-black-700/70 bg-black-900/60 px-4 py-2">
                <button
                  type="button"
                  onClick={() => setShowScheduled((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-12 font-medium text-black-300 hover:text-white"
                  aria-expanded={showScheduled}
                >
                  <CalendarClock className="h-3.5 w-3.5 text-purple-400" />
                  Scheduled replies ({scheduled.length})
                  {showScheduled ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
                {showScheduled && (
                  <div className="mt-2 space-y-2">
                    {isDemoMode && (
                      <p className="text-11 text-amber-300/90">
                        Scheduled (demo) — simulated when due, never actually
                        sent.
                      </p>
                    )}
                    {scheduled.length === 0 ? (
                      <p className="text-12 text-black-400">
                        No replies scheduled. Use the Schedule button below to
                        queue one.
                      </p>
                    ) : (
                      scheduled.map((row) => {
                        const contact =
                          summaries.find((s) => s.id === row.conversation_id)
                            ?.contact_name ?? "Conversation";
                        return (
                          <div
                            key={row.id}
                            className="flex items-start justify-between gap-3 rounded-lg border border-black-700 bg-black-800/60 px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p
                                className="text-12 font-medium text-white"
                                title={`Scheduled for ${formatDateTimeTz(row.scheduled_at)}`}
                              >
                                {contact} ·{" "}
                                {formatDate(row.scheduled_at, "short")}
                                {formatTimeShort(row.scheduled_at)
                                  ? ` · ${formatTimeShort(row.scheduled_at)}`
                                  : ""}
                              </p>
                              <p className="text-12 text-black-300 line-clamp-1">
                                {row.body}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCancelScheduled(row.id)}
                              disabled={cancellingId === row.id}
                              className="shrink-0 rounded-md bg-black-700 px-2 py-1 text-11 font-medium text-white hover:bg-rose-600 disabled:opacity-50"
                            >
                              {cancellingId === row.id ? "Cancelling…" : "Cancel"}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* Reply Composer / LinkedIn notice */}
              <div className="p-4 border-t border-black-700/70 bg-black-900/80 shrink-0">
                {isLinkedIn ? (
                  <div className="rounded-xl border border-blue-500/30 bg-blue-950/20 px-4 py-3 text-12 text-blue-200 flex items-start gap-2.5">
                    <Linkedin className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" />
                    <p>
                      Replies via LinkedIn require an authorized LinkedIn
                      integration. None is connected, so sending is disabled —
                      nothing here can message this contact. Voice notes
                      can&apos;t be delivered on LinkedIn either; they are
                      delivered as email attachments.
                    </p>
                  </div>
                ) : (
                  <form onSubmit={handleSendReply} className="space-y-2.5">
                    <input
                      type="text"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="Subject"
                      className="input-field py-2 text-12"
                      aria-label="Reply subject"
                    />
                    <div className="flex gap-2.5">
                      <textarea
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        placeholder="Write your reply…"
                        rows={3}
                        className="input-field py-2.5 text-13 flex-1 resize-none"
                        aria-label="Reply message"
                      />
                      <button
                        type="submit"
                        disabled={(!replyText.trim() && !voiceNote) || sending}
                        className="inline-flex items-center gap-1.5 self-end rounded-xl bg-purple-600 hover:bg-purple-500 px-5 py-2.5 text-13 font-semibold text-white shadow-glow-purple transition-all disabled:opacity-40"
                      >
                        {sending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        <span>{sending ? "Sending…" : "Send"}</span>
                      </button>
                    </div>
                    {/* Co-pilot: AI draft + snippet picker (drafts are for review — never auto-sent) */}
                    <div className="relative flex flex-wrap items-center gap-2">
                      {/* WF-12: autosave status for the persisted composer draft. */}
                      {draftStatus && (
                        <span className="text-11 text-black-400" data-testid="draft-status">
                          {draftStatus}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={handleDraftReply}
                        disabled={drafting}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-black-800 px-3 py-2 text-12 font-medium text-white hover:bg-black-700 disabled:opacity-50"
                      >
                        {drafting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5 text-orange-300" />
                        )}
                        <span>{drafting ? "Drafting…" : "Draft with AI"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSnippetPickerOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-black-800 px-3 py-2 text-12 font-medium text-white hover:bg-black-700"
                        aria-expanded={snippetPickerOpen}
                      >
                        <MessageSquare className="h-3.5 w-3.5 text-purple-300" />
                        <span>Snippets</span>
                        <ChevronDown
                          className={`h-3.5 w-3.5 transition-transform ${
                            snippetPickerOpen ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                      {snippetPickerOpen && (
                        <div className="absolute left-0 top-full z-20 mt-1 w-80 max-w-full rounded-xl border border-black-600 bg-black-800 shadow-xl overflow-hidden">
                          {snippets.length === 0 ? (
                            <p className="px-3.5 py-3 text-12 text-black-400">
                              No snippets yet — add some in the snippet library
                              on the AI Personalization page.
                            </p>
                          ) : (
                            <ul className="max-h-56 overflow-y-auto divide-y divide-black-700/60">
                              {snippets.map((s) => (
                                <li key={s.id}>
                                  <button
                                    type="button"
                                    onClick={() => insertSnippet(s)}
                                    className="block w-full px-3.5 py-2.5 text-left hover:bg-black-700/60"
                                  >
                                    <span className="flex items-center gap-2 text-12 font-medium text-white">
                                      {s.title}
                                      <span className="rounded bg-black-700 px-1.5 py-0.5 text-10 text-black-300">
                                        {s.category}
                                      </span>
                                    </span>
                                    <span className="mt-0.5 block truncate text-11 text-black-400">
                                      {s.body}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                    {draftNote && (
                      <p
                        className={`flex items-start gap-1.5 text-12 ${
                          draftNote.tone === "error"
                            ? "text-rose-300"
                            : draftNote.tone === "simulated"
                              ? "text-amber-300"
                              : "text-emerald-300"
                        }`}
                        role="status"
                      >
                        {draftNote.tone === "error" ? (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        )}
                        <span>{draftNote.text}</span>
                      </p>
                    )}
                    {/* Schedule this reply for later — stores it, sends nothing now */}
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 text-12 text-black-300">
                        <Clock className="h-3.5 w-3.5 text-purple-300" />
                        Schedule for
                      </label>
                      <input
                        type="datetime-local"
                        value={scheduleAt}
                        onChange={(e) => setScheduleAt(e.target.value)}
                        className="input-field py-1.5 text-12 w-auto"
                        aria-label="Schedule date and time"
                      />
                      <button
                        type="button"
                        onClick={handleScheduleReply}
                        disabled={!replyText.trim() || scheduling}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-black-800 px-3 py-2 text-12 font-medium text-white hover:bg-black-700 disabled:opacity-40"
                      >
                        {scheduling ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CalendarClock className="h-3.5 w-3.5 text-purple-300" />
                        )}
                        <span>{scheduling ? "Scheduling…" : "Schedule"}</span>
                      </button>
                      {isDemoMode && (
                        <span className="text-11 text-amber-300/90">
                          Demo Mode: scheduled replies are simulated when due,
                          never actually sent.
                        </span>
                      )}
                    </div>
                    {scheduleNote && (
                      <p
                        className={`flex items-start gap-1.5 text-12 ${
                          scheduleNote.tone === "error"
                            ? "text-rose-300"
                            : scheduleNote.tone === "simulated"
                              ? "text-amber-300"
                              : "text-emerald-300"
                        }`}
                        role="status"
                      >
                        <Clock className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                        <span>{scheduleNote.text}</span>
                      </p>
                    )}
                    <VoiceComposer
                      text={replyText}
                      onTextChange={setReplyText}
                      language={voiceLanguage}
                      onLanguageChange={setVoiceLanguage}
                      mode={thread.mode}
                      note={voiceNote}
                      onNoteChange={setVoiceNote}
                      deliveryNote={
                        thread.mode === "demo"
                          ? "Voice notes are delivered as email attachments. In Demo Mode the recording stays in your browser and the send is simulated — nothing is emailed."
                          : "Voice notes are delivered as an email attachment with this reply."
                      }
                    />
                    <EmailContentHints
                      subject={subject}
                      body={replyText}
                      context="reply"
                    />
                    {sendError && (
                      <p className="flex items-center gap-1.5 text-12 text-rose-300">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        {sendError}
                      </p>
                    )}
                  </form>
                )}
              </div>
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-black-400">
              <MessageSquare className="h-10 w-10 text-black-600 mb-3" />
              <p className="text-14 font-medium text-white">No conversation selected</p>
              <p className="text-12 text-black-400 mt-1">
                Select a conversation from the left panel to inspect messages and reply.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
