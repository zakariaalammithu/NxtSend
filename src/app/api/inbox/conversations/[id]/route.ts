import { NextResponse } from "next/server";
import { resolveInboxContext } from "@/lib/server/inbox";
import { getEmailState } from "@/lib/email";

export const dynamic = "force-dynamic";

/**
 * GET /api/inbox/conversations/[id]
 *
 * Returns the full thread AND marks it read: the conversation's unread
 * inbound messages get `read_at` set (persisted), so the unread badge
 * and list state are correct on every client afterwards.
 */
export async function GET(
  req: Request,
  { params }: { params: { id: string } }
) {
  const ctx = await resolveInboxContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  // WF-11: forward the thread paging params to the repository
  // (default one page of 500, oldest first). `limit` is clamped to
  // 1–500 and `offset` to >= 0 — an out-of-range value reads as the
  // nearest valid page, never an error.
  const search = new URL(req.url).searchParams;
  // NB: Number(null) is 0, so a missing param must read as NaN
  // (the default) rather than 0 (which would clamp to limit 1).
  const limitParam = search.get("limit");
  const offsetParam = search.get("offset");
  const rawLimit = limitParam === null ? NaN : Number(limitParam);
  const rawOffset = offsetParam === null ? NaN : Number(offsetParam);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(500, Math.max(1, Math.floor(rawLimit)))
    : 500;
  const offset = Number.isFinite(rawOffset)
    ? Math.max(0, Math.floor(rawOffset))
    : 0;

  try {
    // Mark read first so the returned messages carry fresh read_at.
    await ctx.repo.markConversationRead(ctx.workspaceId, params.id);
    const thread = await ctx.repo.getThread(ctx.workspaceId, params.id, {
      limit,
      offset,
    });
    if (!thread) {
      return NextResponse.json(
        { error: "Conversation not found in this workspace." },
        { status: 404 }
      );
    }
    const unreadCount = await ctx.repo.getUnreadConversationCount(ctx.workspaceId);
    return NextResponse.json({
      mode: ctx.mode,
      emailState: getEmailState(),
      conversation: thread.conversation,
      messages: thread.messages,
      total: thread.total,
      limit,
      offset,
      unreadCount,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: `Failed to load conversation: ${err instanceof Error ? err.message : "unknown error"}`,
      },
      { status: 500 }
    );
  }
}
