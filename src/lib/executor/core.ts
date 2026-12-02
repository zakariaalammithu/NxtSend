/**
 * Sequence executor — the decision engine.
 *
 * Pure helpers (channel mapping, due-time math, stop-rule evaluation)
 * plus `executeDueSteps`, the orchestrator that walks enrollments
 * against an injected ExecutorStore + EmailProviderAdapter +
 * LinkedInProviderAdapter.
 *
 * Per enrollment, at most ONE step is processed per scan (the next
 * step); pacing comes from each step's `delay_hours`, measured from
 * the previous step's execution (or from enrollment for step 1).
 *
 * Stop rules are evaluated BEFORE the step executes:
 *   - the lead replied (any inbound message at/after enrollment)
 *     → enrollment stops, reason "reply received";
 *   - the lead's email is suppressed (bounce / complaint / unsubscribe
 *     / manual) → enrollment stops. The email adapter independently
 *     re-checks suppression before any provider call and fails closed,
 *     so this is a second, earlier line of defence with better records.
 *
 * At-most-once: the store claims (enrollment, step_order) BEFORE any
 * send. Terminal outcomes keep the claim; transient ones (provider
 * error, not configured, plan limit) release it so the step stays due
 * for the next scan — those attempts are still recorded in the
 * campaign activity log and the run summary.
 *
 * LinkedIn (LNK-01): a LinkedIn step whose provider is not connected
 * — or whose step type has no adapter capability — is BLOCKED before
 * any gate, claim, or counter touch: no claim, no execution row, no
 * advance, `last_step_at` untouched, one aggregated
 * `step_blocked_provider` activity entry per campaign per scan. The
 * step stays due. Only when the adapter state is "connected" AND the
 * step type is a capability does the step claim and dispatch through
 * the adapter; warm-up/safety budget counters increment only after a
 * real provider success.
 *
 * Working hours (WF-02): the workspace working-hours/weekday window
 * gates EMAIL steps too, not just LinkedIn — an email step outside
 * the window is deferred (no claim, stays due), never dropped.
 *
 * Safety reads fail closed (API-04): a throwing safety/warm-up read
 * defers the step with reason `safety_check_failed` instead of
 * silently running the gate on defaults.
 *
 * Rendered length (WF-07): a rendered message longer than
 * MAX_RENDERED_MESSAGE_CHARS is deferred + flagged, never sent
 * truncated — the claim is released so the step stays due until the
 * step is edited shorter.
 *
 * Scheduled campaigns (WF-17): a campaign whose scheduled_start_at
 * is in the future is skipped (status "scheduled" never reaches the
 * executor's active-campaign load, and an active campaign with a
 * future start is skipped here as belt-and-braces).
 */

import type { CampaignStep, Lead } from "@/types";
import { checkLimit } from "@/lib/billing/limits";

/**
 * WF-07: the longest rendered message the executor will send. It
 * matches the stored step-content validation cap (100,000 chars in
 * src/lib/validation/schemas.ts): a render longer than the maximum
 * storable content can only come from variable expansion, so it is
 * deferred + flagged instead of sent truncated.
 */
export const MAX_RENDERED_MESSAGE_CHARS = 100_000;
import { renderTemplate } from "@/lib/ai/prompt";
import type { EmailProviderAdapter } from "@/lib/email/types";
import { getEmailReplyTo } from "@/lib/email/state";
import {
  parseStepVoiceNote,
  resolveStepVoiceAttachment,
} from "@/lib/voice/attachments";
import {
  createLinkedInAdapter,
  type LinkedInCapability,
  type LinkedInProviderAdapter,
} from "@/lib/linkedin";
import {
  deriveStatus,
  effectiveCaps,
  graduateTransition,
  isWarmupComplete,
  phaseDay,
  stepTypeToWarmupAction,
  type AccountWarmupState,
} from "@/lib/linkedin/warmup";
import type { WarmupLimits } from "@/types";
import {
  defaultSafetySettings,
  type SafetySettings,
} from "@/lib/data/safety-settings";
import {
  describeWorkingWindow,
  effectiveConnectionCap,
  evaluateSafetyGate,
  isWithinWorkingWindow,
  type SafetyGateReason,
} from "./safety";
import {
  stepExecutionKey,
  emptyRunSummary,
  type ExecutorCampaign,
  type ExecutorEnrollment,
  type ExecutorStore,
  type ExecutorRunSummary,
  type LeadSignals,
  type SenderIdentity,
  type StepChannel,
} from "./types";

// ── Pure helpers ────────────────────────────────────────────────────────────

export function stepChannel(step: Pick<CampaignStep, "step_type">): StepChannel {
  switch (step.step_type) {
    case "email":
      return "email";
    case "connection_request":
    case "linkedin_message":
    // Closely-style LinkedIn touch steps (migration 011): same
    // treatment as every LinkedIn step — recorded skipped, never sent.
    case "like_post":
    case "view_profile":
    case "endorse_skills":
      return "linkedin";
    default:
      return "none"; // wait / condition — time-based, no message
  }
}

/** When the enrollment's NEXT step becomes due. */
export function stepDueAt(
  enrollment: Pick<ExecutorEnrollment, "enrolled_at" | "last_step_at">,
  step: Pick<CampaignStep, "delay_hours">
): string {
  const base = enrollment.last_step_at ?? enrollment.enrolled_at;
  return new Date(
    new Date(base).getTime() + Math.max(0, step.delay_hours) * 3_600_000
  ).toISOString();
}

export function isStepDue(
  enrollment: Pick<ExecutorEnrollment, "enrolled_at" | "last_step_at">,
  step: Pick<CampaignStep, "delay_hours">,
  now: Date
): boolean {
  return new Date(stepDueAt(enrollment, step)).getTime() <= now.getTime();
}

export type StopDecision =
  | { reason: "reply"; detail: string }
  | { reason: "suppressed"; suppression: string; detail: string }
  | null;

export function evaluateStopRules(signals: LeadSignals): StopDecision {
  if (signals.repliedAt) {
    return {
      reason: "reply",
      detail: `Lead replied at ${signals.repliedAt}; sequence stopped before the next step.`,
    };
  }
  if (signals.suppressionReason) {
    const r = signals.suppressionReason.toLowerCase();
    const label = r.includes("unsub")
      ? "unsubscribed"
      : r.includes("complain")
        ? "complained (spam complaint)"
        : r.includes("bounce")
          ? "bounced"
          : `suppressed (${signals.suppressionReason})`;
    return {
      reason: "suppressed",
      suppression: signals.suppressionReason,
      detail: `Recipient is on the suppression list (${label}); sequence stopped and no email was sent.`,
    };
  }
  return null;
}

export function monthPeriodStartIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/** Start of the current UTC day — the warm-up counters' window. */
export function dayPeriodStartIso(now: Date): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  ).toISOString();
}

/**
 * The account a claim row is attributed to (migration 020): the
 * campaign's sender account for the step's channel. Wait/condition
 * steps belong to no account.
 */
export function claimAccountId(
  campaign: ExecutorCampaign,
  channel: StepChannel
): string | null {
  if (channel === "linkedin") return campaign.sender_account_id ?? null;
  if (channel === "email") return campaign.email_account_id ?? null;
  return null;
}

export function leadDisplayName(lead: Lead): string {
  const name = `${lead.first_name ?? ""} ${lead.last_name ?? ""}`.trim();
  return name || lead.email || "Prospect";
}

// ── Orchestrator ────────────────────────────────────────────────────────────

export interface ExecuteDueStepsDeps {
  store: ExecutorStore;
  adapter: EmailProviderAdapter;
  /**
   * LNK-01/LNK-04: the LinkedIn provider adapter the executor
   * dispatches through. Defaults to `createLinkedInAdapter()` (the
   * NotConfigured implementation in this build — every LinkedIn step
   * is BLOCKED, never sent). Tests inject a fake connected adapter.
   */
  linkedinAdapter?: LinkedInProviderAdapter;
  now?: Date;
  /** Max enrollments fetched per page (WF-13: the scan pages through all of them). */
  limit?: number;
  /**
   * Resolves a `voice-notes` bucket path to an email attachment
   * (P6 Stage C). Server runs inject the storage download; without
   * it, storage-sourced step voice notes cannot be attached and the
   * run logs that plainly (the email still sends — text-only).
   */
  resolveVoiceAttachment?: (
    path: string
  ) => Promise<import("@/lib/email/types").EmailAttachment | null>;
}

export async function executeDueSteps(
  deps: ExecuteDueStepsDeps,
  opts: { workspaceId: string | null }
): Promise<ExecutorRunSummary> {
  const { store, adapter } = deps;
  const now = deps.now ?? new Date();
  const nowIso = now.toISOString();
  const summary = emptyRunSummary();
  // LNK-01/LNK-04: the LinkedIn adapter is injected (default: the
  // NotConfigured implementation). Its state is resolved once per
  // scan — a mid-scan provider change takes effect on the next scan.
  const linkedinAdapter = deps.linkedinAdapter ?? createLinkedInAdapter();
  const linkedinState = linkedinAdapter.getState();
  const linkedinConnected = linkedinState === "connected";
  const linkedinCapabilities = linkedinAdapter.getCapabilities();

  const enrollments: ExecutorEnrollment[] = [];
  {
    // WF-13: offset pagination — page through ALL enrollments in
    // `limit`-sized pages instead of inspecting only the first
    // `limit` rows and starving the rest forever. Pages are collected
    // BEFORE any enrollment is processed: processing mutates
    // enrollments (advance/complete/stop), which would shift an
    // offset window and skip rows mid-scan. The seen-set guard stops
    // the loop if a store ever returns a page with no new rows (a
    // store that ignores `offset` would otherwise loop forever).
    const pageSize = deps.limit ?? 200;
    const seen = new Set<string>();
    let offset = 0;
    for (;;) {
      const page = await store.listEnrollments(opts.workspaceId, pageSize, offset);
      if (page.length === 0) break;
      let added = 0;
      for (const enrollment of page) {
        if (seen.has(enrollment.id)) continue;
        seen.add(enrollment.id);
        enrollments.push(enrollment);
        added++;
      }
      if (added === 0) break;
      offset += page.length;
      if (page.length < pageSize) break;
    }
  }

  // PERF-01: batch-fetch campaigns + leads for the enrollment set
  // (one query per set when the store supports it) instead of one
  // round trip per enrollment. Batched per workspace so a
  // multi-workspace scan never mixes tenants. Per-enrollment
  // claiming stays atomic.
  const batchedCampaignsByWorkspace = new Map<
    string,
    Map<string, ExecutorCampaign>
  >();
  const batchedLeadsByWorkspace = new Map<string, Map<string, Lead>>();
  if (store.getCampaignsByIds || store.getLeadsByIds) {
    const byWorkspace = new Map<string, ExecutorEnrollment[]>();
    for (const e of enrollments) {
      const list = byWorkspace.get(e.workspace_id) ?? [];
      list.push(e);
      byWorkspace.set(e.workspace_id, list);
    }
    for (const [ws, group] of Array.from(byWorkspace.entries())) {
      if (store.getCampaignsByIds) {
        batchedCampaignsByWorkspace.set(
          ws,
          await store.getCampaignsByIds(
            ws,
            Array.from(new Set(group.map((e) => e.campaign_id)))
          )
        );
      }
      if (store.getLeadsByIds) {
        batchedLeadsByWorkspace.set(
          ws,
          await store.getLeadsByIds(
            ws,
            Array.from(new Set(group.map((e) => e.lead_id)))
          )
        );
      }
    }
  }

  const stepsByCampaign = new Map<string, CampaignStep[]>();
  const campaignNames = new Map<string, string>();
  // Per-workspace monthly email usage, counted once and incremented
  // locally as this run sends — the plan limit can never be overshot
  // by a single scan.
  const usageByWorkspace = new Map<string, { plan: string; used: number; limit: number }>();
  const overLimitCampaigns = new Map<string, { workspaceId: string; name: string; deferred: number }>();
  // WF-07: one aggregated entry per campaign for overlong renders.
  const overlongDeferredCampaigns = new Map<
    string,
    { workspaceId: string; campaignId: string; name: string; deferred: number; maxChars: number }
  >();
  // Sender identities ({my_*} variables) resolved once per campaign.
  const senderByCampaign = new Map<string, SenderIdentity | null>();
  // LinkedIn sender identities, resolved once per campaign.
  const linkedinSenderByCampaign = new Map<string, SenderIdentity | null>();
  // Real LinkedIn sends per account, resolved once per account per
  // scan (LNK-06: lazy warm-up graduation needs ≥1 real send).
  const realSentTotalByAccount = new Map<string, number>();
  // Warm-up gate state (migration 020): program states resolved once
  // per account per scan; today's usage counted once per
  // (account, action) and incremented locally per dispatch — the
  // same once-per-scan discipline as the plan limit above, so a
  // single scan can never overshoot a warm-up cap either.
  const warmupStateByAccount = new Map<string, AccountWarmupState | null>();
  const warmupUsageByAccountAction = new Map<string, number>();
  const warmupDeferredCampaigns = new Map<
    string,
    {
      workspaceId: string;
      campaignId: string;
      name: string;
      accountName: string;
      day: number;
      action: keyof WarmupLimits;
      cap: number;
      deferred: number;
    }
  >();
  // Safety gate state (migration 022): settings resolved once per
  // workspace per scan (a missing row reads as the built-in
  // defaults); today's workspace connection count resolved once per
  // workspace and incremented locally per dispatch — the same
  // once-per-scan discipline as the warm-up counters. The gate
  // engages only when the store implements both safety methods;
  // stores without them leave LinkedIn behaviour untouched.
  const safetyCapable = Boolean(
    store.getSafetySettings && store.countLinkedInConnectionsToday
  );
  const safetySettingsByWorkspace = new Map<string, SafetySettings | null>();
  const safetyUsageByWorkspace = new Map<string, number>();
  const safetyDeferredCampaigns = new Map<
    string,
    {
      workspaceId: string;
      campaignId: string;
      name: string;
      reason: SafetyGateReason;
      windowLabel: string;
      cap: number;
      used: number;
      deferred: number;
      /** Which channel was deferred (WF-02 gates email too). */
      channel: StepChannel;
    }
  >();
  // LNK-01: one aggregated `step_blocked_provider` entry per
  // (campaign, reason) per scan — blocked steps are held, never
  // claimed, so a scan over many enrollments must not flood the log.
  const blockedCampaigns = new Map<
    string,
    {
      workspaceId: string;
      campaignId: string;
      name: string;
      reason: "provider_not_connected" | "action_not_supported" | "no_sender_account";
      stepType: string;
      deferred: number;
    }
  >();
  // API-04: one aggregated entry per campaign for steps deferred
  // because a safety/warm-up read failed (fail-closed).
  const safetyCheckFailedCampaigns = new Map<
    string,
    { workspaceId: string; campaignId: string; name: string; deferred: number; error: string }
  >();

  // LNK-15: a live run whose store has no safety surface runs with
  // an inert gate — warn in the run summary (demo mode is exempt:
  // the demo store always has the surface).
  if (!safetyCapable && !store.simulated) {
    summary.safetyGateInert = true;
    summary.log.push(
      "Warning: this store has no safety surface, so the working-hours / daily-cap safety gate is inert for this scan — steps were not safety-checked."
    );
  }

  /**
   * Safety settings for one workspace, resolved once per scan and
   * cached. API-04: a read ERROR throws (fail-closed) — callers
   * defer the step with `safety_check_failed`; a missing row is NOT
   * an error and reads as the built-in defaults.
   */
  const resolveSafetySettings = async (
    workspaceId: string
  ): Promise<SafetySettings | null> => {
    const cached = safetySettingsByWorkspace.get(workspaceId);
    if (cached !== undefined) return cached;
    if (!safetyCapable) return null;
    const settings = await store.getSafetySettings!(workspaceId);
    safetySettingsByWorkspace.set(workspaceId, settings);
    return settings;
  };

  const deferSafetyCheckFailed = async (
    workspaceId: string,
    campaign: ExecutorCampaign,
    err: unknown
  ): Promise<void> => {
    summary.safetyCheckFailed++;
    const message = err instanceof Error ? err.message : String(err);
    const agg = safetyCheckFailedCampaigns.get(campaign.id) ?? {
      workspaceId,
      campaignId: campaign.id,
      name: campaign.name,
      deferred: 0,
      error: message,
    };
    agg.deferred++;
    safetyCheckFailedCampaigns.set(campaign.id, agg);
    summary.log.push(
      `Campaign "${campaign.name}": step deferred — safety check failed (${message}). The step remains due.`
    );
  };

  const deferBlocked = (
    workspaceId: string,
    campaign: ExecutorCampaign,
    step: CampaignStep,
    reason:
      | "provider_not_connected"
      | "action_not_supported"
      | "no_sender_account"
  ): void => {
    summary.blockedLinkedIn++;
    const aggKey = `${campaign.id}:${reason}`;
    const agg = blockedCampaigns.get(aggKey) ?? {
      workspaceId,
      campaignId: campaign.id,
      name: campaign.name,
      reason,
      stepType: step.step_type,
      deferred: 0,
    };
    agg.deferred++;
    blockedCampaigns.set(aggKey, agg);
  };

  /**
   * WF-07: defer + flag a rendered message that exceeds
   * MAX_RENDERED_MESSAGE_CHARS. The claim is released so the step
   * stays due; the owner must edit the step shorter — the message
   * is never sent truncated. Returns true when the step was
   * deferred (the caller then `continue`s).
   */
  const deferOverlong = async (opts: {
    workspaceId: string;
    campaign: ExecutorCampaign;
    step: CampaignStep;
    claimId: string;
    part: "subject" | "body";
    chars: number;
  }): Promise<boolean> => {
    if (opts.chars <= MAX_RENDERED_MESSAGE_CHARS) return false;
    await store.releaseStepExecution(opts.claimId);
    summary.overlongDeferred++;
    const agg = overlongDeferredCampaigns.get(opts.campaign.id) ?? {
      workspaceId: opts.workspaceId,
      campaignId: opts.campaign.id,
      name: opts.campaign.name,
      deferred: 0,
      maxChars: 0,
    };
    agg.deferred++;
    agg.maxChars = Math.max(agg.maxChars, opts.chars);
    overlongDeferredCampaigns.set(opts.campaign.id, agg);
    summary.log.push(
      `Campaign "${opts.campaign.name}": step ${opts.step.step_order} deferred — rendered ${opts.part} is ${opts.chars.toLocaleString()} chars (max ${MAX_RENDERED_MESSAGE_CHARS.toLocaleString()}). Nothing was sent; edit the step shorter.`
    );
    return true;
  };

  for (const enrollment of enrollments) {
    summary.scanned++;
    // PERF-01: prefer the batch-prefetched rows; fall back to the
    // per-enrollment read for stores (or rows) without a batch.
    const campaign =
      batchedCampaignsByWorkspace
        .get(enrollment.workspace_id)
        ?.get(enrollment.campaign_id) ??
      (await store.getCampaign(
        enrollment.workspace_id,
        enrollment.campaign_id
      ));
    if (!campaign || campaign.status !== "active") continue;
    campaignNames.set(campaign.id, campaign.name);
    // WF-17: skip a campaign scheduled for a future start — an
    // active campaign whose scheduled_start_at is still ahead (rows
    // created before the `scheduled` status existed, or activated
    // early by hand). The step stays due until the start arrives,
    // when the activation job flips the campaign live.
    const scheduledStartAt = campaign.scheduled_start_at ?? null;
    if (
      scheduledStartAt &&
      !Number.isNaN(new Date(scheduledStartAt).getTime()) &&
      new Date(scheduledStartAt).getTime() > now.getTime()
    ) {
      summary.skippedScheduled++;
      continue;
    }
    const workspaceId = campaign.workspace_id;

    let steps = stepsByCampaign.get(campaign.id);
    if (!steps) {
      steps = (await store.getSteps(campaign.id)).slice().sort(
        (a, b) => a.step_order - b.step_order
      );
      stepsByCampaign.set(campaign.id, steps);
    }
    if (steps.length === 0) continue;

    if (enrollment.current_step >= steps.length) {
      await store.updateEnrollment(enrollment.id, { status: "completed" });
      summary.completedEnrollments++;
      continue;
    }

    const step = steps[enrollment.current_step];
    if (!isStepDue(enrollment, step, now)) continue;
    summary.due++;

    const lead =
      batchedLeadsByWorkspace.get(workspaceId)?.get(enrollment.lead_id) ??
      (await store.getLead(workspaceId, enrollment.lead_id));
    if (!lead) {
      // The lead row vanished (deleted after enrollment): stop with a
      // recorded reason instead of looping forever.
      const claim = await store.claimStepExecution({
        workspace_id: workspaceId,
        campaign_id: campaign.id,
        enrollment_id: enrollment.id,
        lead_id: enrollment.lead_id,
        step_order: step.step_order,
        step_type: step.step_type,
        channel: stepChannel(step),
        account_id: claimAccountId(campaign, stepChannel(step)),
        idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
        simulated: store.simulated,
      });
      if (!claim) {
        summary.alreadyClaimed++;
        continue;
      }
      await store.completeStepExecution(claim.id, {
        status: "stopped",
        detail: "Lead no longer exists; enrollment stopped.",
      });
      await store.updateEnrollment(enrollment.id, { status: "stopped" });
      summary.stoppedMissingLead++;
      await store.appendActivity(workspaceId, {
        campaign_id: campaign.id,
        action: "enrollment_stopped",
        details: `Enrollment stopped before step ${step.step_order}: the lead no longer exists.`,
      });
      continue;
    }

    // ── Stop rules ──────────────────────────────────────────────────
    // WF-14: the reply signal is scoped to THIS enrollment's
    // campaign and the step's channel — a reply to another campaign
    // (or on another channel) must not stop this sequence.
    const stepChannelValue = stepChannel(step);
    const signals = await store.getLeadSignals(
      workspaceId,
      lead,
      enrollment.enrolled_at,
      {
        campaignId: campaign.id,
        channel:
          stepChannelValue === "email" || stepChannelValue === "linkedin"
            ? stepChannelValue
            : undefined,
      }
    );
    const stop = evaluateStopRules(signals);
    if (stop) {
      const claim = await store.claimStepExecution({
        workspace_id: workspaceId,
        campaign_id: campaign.id,
        enrollment_id: enrollment.id,
        lead_id: lead.id,
        step_order: step.step_order,
        step_type: step.step_type,
        channel: stepChannel(step),
        account_id: claimAccountId(campaign, stepChannel(step)),
        idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
        simulated: store.simulated,
      });
      if (!claim) {
        summary.alreadyClaimed++;
        continue;
      }
      await store.completeStepExecution(claim.id, {
        status: "stopped",
        detail: stop.detail,
      });
      await store.updateEnrollment(enrollment.id, { status: "stopped" });
      if (stop.reason === "reply") summary.stoppedReply++;
      else summary.stoppedSuppression++;
      await store.appendActivity(workspaceId, {
        campaign_id: campaign.id,
        action: "enrollment_stopped",
        details: `${leadDisplayName(lead)}: ${stop.detail}`,
      });
      continue;
    }

    const channel = stepChannel(step);

    // ── Wait / condition steps: time passing IS the execution ──────
    if (channel === "none") {
      const claim = await store.claimStepExecution({
        workspace_id: workspaceId,
        campaign_id: campaign.id,
        enrollment_id: enrollment.id,
        lead_id: lead.id,
        step_order: step.step_order,
        step_type: step.step_type,
        channel,
        account_id: claimAccountId(campaign, channel),
        idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
        simulated: store.simulated,
      });
      if (!claim) {
        summary.alreadyClaimed++;
        continue;
      }
      await store.completeStepExecution(claim.id, {
        status: "executed",
        detail:
          step.step_type === "condition"
            ? "Condition step elapsed. (Step conditions beyond the executor's stop rules are not evaluated in this version.)"
            : `Wait step elapsed (${step.delay_hours}h).`,
      });
      await advance(store, enrollment, steps.length, nowIso, summary);
      summary.waitsExecuted++;
      continue;
    }

    // ── LinkedIn steps: dispatch ONLY through the injected adapter ──
    // LNK-01/LNK-04: the executor never sends LinkedIn itself and
    // never records a LinkedIn step `skipped` for a missing provider.
    // The blocked check below runs FIRST — before the warm-up/safety
    // gates and before any claim — and the capability check runs
    // second. Only a connected adapter + a supported step type
    // reaches the claim and the provider call, and the warm-up/safety
    // budget counters increment only after a real provider success.
    if (channel === "linkedin") {
      const senderAccountId = campaign.sender_account_id ?? null;
      const warmupAction = stepTypeToWarmupAction(step.step_type);

      // ── Blocked check FIRST (LNK-01) ──────────────────────────────
      // No provider → no claim, no execution row, no advance, no
      // counter touch, `last_step_at`/`current_step` untouched. The
      // step stays due; one aggregated `step_blocked_provider`
      // activity entry per campaign per scan (see the end of the run).
      if (!linkedinConnected) {
        deferBlocked(workspaceId, campaign, step, "provider_not_connected");
        continue;
      }
      // A LinkedIn sequence without a sender account cannot be
      // dispatched or attributed — held, not consumed (the launch
      // guard in campaigns.ts normally prevents this state).
      if (!senderAccountId) {
        deferBlocked(workspaceId, campaign, step, "no_sender_account");
        continue;
      }
      // LNK-05: the step type must be an adapter capability. Like /
      // view / endorse have no implementation behind the seam yet, so
      // they are BLOCKED even when a provider is connected — never
      // skipped, never dispatched.
      if (!linkedinCapabilities[step.step_type as LinkedInCapability]) {
        deferBlocked(workspaceId, campaign, step, "action_not_supported");
        continue;
      }

      // ── Safety settings (migration 022) ─────────────────────────
      // Resolved once per workspace per scan; a missing row reads as
      // the built-in defaults (cap 15, 09:00–18:00, Mon–Fri,
      // ramp-up on). API-04: a read ERROR fails closed — the step is
      // deferred with `safety_check_failed`, never gated on defaults.
      // When the store has no safety surface the gate below stays
      // inert and `safetySettings` is null (LNK-15 warns in the run
      // summary for live runs).
      let safetySettings: SafetySettings | null = null;
      try {
        if (safetyCapable) {
          safetySettings = await resolveSafetySettings(workspaceId);
        }
      } catch (err) {
        await deferSafetyCheckFailed(workspaceId, campaign, err);
        continue;
      }
      const effectiveSafety = safetySettings ?? defaultSafetySettings(workspaceId);

      // ── Warm-up gate ──────────────────────────────────────────────
      // Runs BEFORE the claim: when the sender account's program is
      // warming and today's counted usage for this action reached
      // the effective cap, the step is DEFERRED — no claim, no
      // execution row, the step stays due (the plan-limit deferral
      // pattern, one level down: per account + action instead of per
      // workspace). Paused / not_started / graduated programs and
      // accounts with warm-up switched off are never gated. The
      // workspace ramp-up toggle is the master switch: when the
      // owner turned ramp-up off, warm-up gating is skipped (the
      // safety cap + window below still apply).
      //
      // API-04: warm-up reads throw instead of degrading to "no
      // data" — a failed read defers with `safety_check_failed`.
      // LNK-06: lazy graduation requires ≥1 real send
      // (`countLinkedInSentTotal`); a program that never sent stays
      // warming no matter how much wall-clock elapsed.
      try {
        if (
          senderAccountId &&
          warmupAction &&
          store.getAccountWarmupState &&
          store.countLinkedInActionsToday
        ) {
          let wState = warmupStateByAccount.get(senderAccountId);
          // Real sends for this account, resolved once per account
          // per scan (0 when the store cannot answer — fail-closed:
          // no lazy graduation without evidence of a real send).
          let realSentTotal = realSentTotalByAccount.get(senderAccountId);
          if (realSentTotal === undefined) {
            realSentTotal = store.countLinkedInSentTotal
              ? await store
                  .countLinkedInSentTotal(workspaceId, senderAccountId)
                  .catch(() => 0)
              : 0;
            realSentTotalByAccount.set(senderAccountId, realSentTotal);
          }
          if (wState === undefined) {
            wState = await store.getAccountWarmupState(
              workspaceId,
              senderAccountId
            );
            // Lazy graduation: a program whose schedule has elapsed
            // AND that has at least one real send IS graduated —
            // record it (best-effort) the first time a scan observes
            // it, and treat it as graduated from here on.
            if (
              wState &&
              wState.enabled &&
              isWarmupComplete(wState, now, realSentTotal)
            ) {
              const grad = graduateTransition(
                wState,
                now,
                null,
                "lazy",
                realSentTotal
              );
              if (grad) {
                if (store.persistWarmupTransition) {
                  await store
                    .persistWarmupTransition(
                      workspaceId,
                      senderAccountId,
                      grad.patch,
                      wState,
                      grad.entry
                    )
                    .catch(() => {});
                }
                wState = {
                  ...wState,
                  status: "graduated",
                  graduatedAt: grad.patch.graduatedAt ?? nowIso,
                  pausedAt: null,
                };
              }
            }
            warmupStateByAccount.set(senderAccountId, wState);
          }
          if (
            wState &&
            wState.enabled &&
            safetySettings?.ramp_up_enabled !== false &&
            deriveStatus(wState, now, realSentTotal) === "warming"
          ) {
            const cap = effectiveCaps(wState, now, realSentTotal)[warmupAction];
            const usageKey = `${senderAccountId}:${warmupAction}`;
            let used = warmupUsageByAccountAction.get(usageKey);
            if (used === undefined) {
              const counts = await store.countLinkedInActionsToday(
                workspaceId,
                senderAccountId,
                dayPeriodStartIso(now)
              );
              used = counts ? counts[warmupAction] : 0;
              warmupUsageByAccountAction.set(usageKey, used);
            }
            if (used >= cap) {
              summary.warmupDeferred++;
              const aggKey = `${campaign.id}:${senderAccountId}:${warmupAction}`;
              const agg = warmupDeferredCampaigns.get(aggKey) ?? {
                workspaceId,
                campaignId: campaign.id,
                name: campaign.name,
                accountName: wState.displayName,
                day: phaseDay(wState, now),
                action: warmupAction,
                cap,
                deferred: 0,
              };
              agg.deferred++;
              warmupDeferredCampaigns.set(aggKey, agg);
              continue;
            }
          }
        }
      } catch (err) {
        await deferSafetyCheckFailed(workspaceId, campaign, err);
        continue;
      }

      // ── Safe-sending gate (migration 022) ────────────────────────
      // Runs BEFORE the claim, after the warm-up gate: a LinkedIn
      // step outside the workspace working-hours window, or a
      // connection request over the effective daily cap
      // (min(workspace cap, sender account's connection limit)), is
      // DEFERRED — no claim, no execution row, the step stays due.
      // API-04: a failed connection-count read fails closed.
      try {
        if (safetyCapable) {
          const isConnectionRequest = step.step_type === "connection_request";
          let connectionsUsedToday = 0;
          if (isConnectionRequest) {
            const seeded = safetyUsageByWorkspace.get(workspaceId);
            if (seeded === undefined) {
              connectionsUsedToday = await store.countLinkedInConnectionsToday!(
                workspaceId,
                dayPeriodStartIso(now)
              );
              safetyUsageByWorkspace.set(workspaceId, connectionsUsedToday);
            } else {
              connectionsUsedToday = seeded;
            }
          }
          const accountCap = senderAccountId
            ? (warmupStateByAccount.get(senderAccountId)?.dailyLimits
                .connection_requests ?? null)
            : null;
          const cap = effectiveConnectionCap(
            effectiveSafety.daily_connection_cap,
            accountCap
          );
          const decision = evaluateSafetyGate(now, effectiveSafety, {
            isConnectionRequest,
            connectionsUsedToday,
            effectiveCap: cap,
          });
          if (!decision.allowed) {
            summary.safetyDeferred++;
            const aggKey = `${campaign.id}:${decision.reason}`;
            const agg = safetyDeferredCampaigns.get(aggKey) ?? {
              workspaceId,
              campaignId: campaign.id,
              name: campaign.name,
              reason: decision.reason,
              windowLabel: describeWorkingWindow(effectiveSafety),
              cap,
              used: connectionsUsedToday,
              deferred: 0,
              channel: "linkedin",
            };
            agg.deferred++;
            agg.used = connectionsUsedToday;
            safetyDeferredCampaigns.set(aggKey, agg);
            continue;
          }
        }
      } catch (err) {
        await deferSafetyCheckFailed(workspaceId, campaign, err);
        continue;
      }

      // Claim BEFORE dispatch — the at-most-once guard.
      const claim = await store.claimStepExecution({
        workspace_id: workspaceId,
        campaign_id: campaign.id,
        enrollment_id: enrollment.id,
        lead_id: lead.id,
        step_order: step.step_order,
        step_type: step.step_type,
        channel,
        account_id: senderAccountId,
        idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
        simulated: store.simulated,
      });
      if (!claim) {
        summary.alreadyClaimed++;
        continue;
      }

      // Sender ("my_*") variables resolve from the campaign's
      // connected LinkedIn account when the store can provide it.
      let linkedinSender = linkedinSenderByCampaign.get(campaign.id);
      if (linkedinSender === undefined) {
        linkedinSender = store.getSenderIdentity
          ? await store
              .getSenderIdentity(workspaceId, campaign.id, "linkedin")
              .catch(() => null)
          : null;
        linkedinSenderByCampaign.set(campaign.id, linkedinSender);
      }
      const linkedinVars = {
        firstName: lead.first_name,
        lastName: lead.last_name,
        company: lead.company,
        jobTitle: lead.job_title,
        myFirstName: linkedinSender?.firstName,
        myLastName: linkedinSender?.lastName,
        myJobTitle: linkedinSender?.jobTitle,
        myCompanyName: linkedinSender?.companyName,
        customFields: lead.custom_fields ?? {},
      };
      const linkedinBody = renderTemplate(step.content ?? "", linkedinVars);

      // WF-07: rendered-length check at send time — an overlong
      // render is deferred + flagged, never sent truncated.
      if (
        await deferOverlong({
          workspaceId,
          campaign,
          step,
          claimId: claim.id,
          part: "body",
          chars: linkedinBody.length,
        })
      ) {
        continue;
      }

      // Dispatch through the adapter — the ONLY LinkedIn send path.
      const linkedinResult =
        step.step_type === "connection_request"
          ? await linkedinAdapter.sendConnectionRequest({
              accountId: senderAccountId,
              leadId: lead.id,
              leadLinkedInUrl: lead.linkedin_url ?? null,
              note: linkedinBody || undefined,
            })
          : await linkedinAdapter.sendMessage({
              accountId: senderAccountId,
              leadId: lead.id,
              leadLinkedInUrl: lead.linkedin_url ?? null,
              body: linkedinBody,
            });

      if (linkedinResult.ok) {
        const conversationId = await store.ensureConversation(workspaceId, {
          lead_id: lead.id,
          channel: "linkedin",
          contact_name: leadDisplayName(lead),
          contact_email: lead.email ?? "",
          company: lead.company ?? null,
          subject: null,
        });
        const message = await store.insertMessage({
          workspace_id: workspaceId,
          conversation_id: conversationId,
          lead_id: lead.id,
          campaign_id: campaign.id,
          channel: "linkedin",
          direction: "outbound",
          subject: null,
          content: linkedinBody,
          status: "sent",
          is_demo: store.simulated,
          provider: linkedinAdapter.provider,
          provider_message_id: linkedinResult.providerMessageId,
          idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
          sent_at: nowIso,
        });
        await store.completeStepExecution(claim.id, {
          status: "sent",
          detail: linkedinResult.message,
          message_id: message.id,
          provider: linkedinAdapter.provider,
          provider_message_id: linkedinResult.providerMessageId,
        });
        // LNK-01/LNK-02: the dispatch counts against today's
        // warm-up/safety budgets ONLY after a real provider success
        // — a blocked, deferred, or failed step never touches them.
        if (senderAccountId && warmupAction) {
          const usageKey = `${senderAccountId}:${warmupAction}`;
          const counted = warmupUsageByAccountAction.get(usageKey);
          if (counted !== undefined) {
            warmupUsageByAccountAction.set(usageKey, counted + 1);
          }
        }
        if (step.step_type === "connection_request") {
          const counted = safetyUsageByWorkspace.get(workspaceId);
          if (counted !== undefined) {
            safetyUsageByWorkspace.set(workspaceId, counted + 1);
          }
        }
        summary.sent++;
        await store.appendActivity(workspaceId, {
          campaign_id: campaign.id,
          action: "step_sent",
          details: `Step ${step.step_order} (${step.step_type}) for ${leadDisplayName(lead)} sent via LinkedIn provider ${linkedinAdapter.provider} (provider message ID ${linkedinResult.providerMessageId}).`,
        });
        await advance(store, enrollment, steps.length, nowIso, summary);
        continue;
      }

      // The adapter refused after the claim (e.g. the provider went
      // away mid-scan): transient — release the claim so the step
      // stays due; the attempt is recorded in the activity log.
      await store.releaseStepExecution(claim.id);
      summary.errors++;
      summary.log.push(
        `Step ${step.step_order} (${step.step_type}) for ${leadDisplayName(lead)} not sent (${linkedinResult.code}): ${linkedinResult.message}`
      );
      await store.appendActivity(workspaceId, {
        campaign_id: campaign.id,
        action: "step_send_failed",
        details: `Step ${step.step_order} (${step.step_type}) for ${leadDisplayName(lead)} was NOT sent (${linkedinResult.code}): ${linkedinResult.message} The step remains due and will be retried by a later scan.`,
      });
      continue;
    }

    // ── Email steps ─────────────────────────────────────────────────
    const recipient = (lead.email ?? "").trim().toLowerCase();
    if (!recipient) {
      const claim = await store.claimStepExecution({
        workspace_id: workspaceId,
        campaign_id: campaign.id,
        enrollment_id: enrollment.id,
        lead_id: lead.id,
        step_order: step.step_order,
        step_type: step.step_type,
        channel,
        account_id: claimAccountId(campaign, channel),
        idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
        simulated: store.simulated,
      });
      if (!claim) {
        summary.alreadyClaimed++;
        continue;
      }
      await store.completeStepExecution(claim.id, {
        status: "skipped",
        detail: "Lead has no email address; email step skipped.",
      });
      await advance(store, enrollment, steps.length, nowIso, summary);
      summary.skippedNoEmail++;
      continue;
    }

    // ── Working-hours gate (WF-02) ────────────────────────────────
    // The workspace working-hours/weekday window gates EMAIL steps
    // too — the settings are workspace sending rules, not
    // LinkedIn-only. Outside the window the step is DEFERRED: no
    // claim, no execution row, the step stays due for a later scan.
    // API-04: a failed safety read defers with
    // `safety_check_failed`. Stores without a safety surface leave
    // email behaviour untouched (LNK-15 warns in the run summary
    // for live runs).
    if (safetyCapable) {
      try {
        const emailSafety = await resolveSafetySettings(workspaceId);
        const window = emailSafety ?? defaultSafetySettings(workspaceId);
        if (!isWithinWorkingWindow(now, window)) {
          summary.safetyDeferred++;
          const aggKey = `${campaign.id}:outside_working_hours:email`;
          const agg = safetyDeferredCampaigns.get(aggKey) ?? {
            workspaceId,
            campaignId: campaign.id,
            name: campaign.name,
            reason: "outside_working_hours",
            windowLabel: describeWorkingWindow(window),
            cap: 0,
            used: 0,
            deferred: 0,
            channel: "email",
          };
          agg.deferred++;
          safetyDeferredCampaigns.set(aggKey, agg);
          continue;
        }
      } catch (err) {
        await deferSafetyCheckFailed(workspaceId, campaign, err);
        continue;
      }
    }

    // Plan sending limit — checked BEFORE claiming so the step stays
    // due for a later scan (e.g. next month or after a plan upgrade).
    let usage = usageByWorkspace.get(workspaceId);
    if (!usage) {
      const plan = await store.getWorkspacePlan(workspaceId);
      const used = await store.countEmailsThisMonth(
        workspaceId,
        monthPeriodStartIso(now)
      );
      const check = checkLimit(plan, "emailsPerMonth", used);
      usage = { plan, used, limit: check.limit };
      usageByWorkspace.set(workspaceId, usage);
    }
    if (usage.used >= usage.limit) {
      summary.overLimit++;
      const entry = overLimitCampaigns.get(campaign.id) ?? {
        workspaceId,
        name: campaign.name,
        deferred: 0,
      };
      entry.deferred++;
      overLimitCampaigns.set(campaign.id, entry);
      continue;
    }

    // Claim BEFORE sending — the at-most-once guard.
    const claim = await store.claimStepExecution({
      workspace_id: workspaceId,
      campaign_id: campaign.id,
      enrollment_id: enrollment.id,
      lead_id: lead.id,
      step_order: step.step_order,
      step_type: step.step_type,
      channel,
      account_id: claimAccountId(campaign, channel),
      idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
      simulated: store.simulated,
    });
    if (!claim) {
      summary.alreadyClaimed++;
      continue;
    }

    // Sender ("my_*") variables resolve from the campaign's connected
    // email account when the store can provide it (accounts model,
    // migration 011); otherwise they render their {my_*:fallback}.
    let sender = senderByCampaign.get(campaign.id);
    if (sender === undefined) {
      sender = store.getSenderIdentity
        ? await store
            .getSenderIdentity(workspaceId, campaign.id, "email")
            .catch(() => null)
        : null;
      senderByCampaign.set(campaign.id, sender);
    }
    const vars = {
      firstName: lead.first_name,
      lastName: lead.last_name,
      company: lead.company,
      jobTitle: lead.job_title,
      myFirstName: sender?.firstName,
      myLastName: sender?.lastName,
      myJobTitle: sender?.jobTitle,
      myCompanyName: sender?.companyName,
      // Custom fields (e.g. extra CSV columns) resolve {{custom_name}}
      // variables.
      customFields: lead.custom_fields ?? {},
    };
    const subject = renderTemplate(step.subject ?? "", vars);
    const content = renderTemplate(step.content ?? "", vars);

    // WF-07: rendered-length check at send time — an overlong render
    // is deferred + flagged, never sent truncated.
    if (
      (await deferOverlong({
        workspaceId,
        campaign,
        step,
        claimId: claim.id,
        part: "subject",
        chars: subject.length,
      })) ||
      (await deferOverlong({
        workspaceId,
        campaign,
        step,
        claimId: claim.id,
        part: "body",
        chars: content.length,
      }))
    ) {
      continue;
    }

    // Voice note (P6 Stage C): an email step may carry a recorded
    // note in step.config.voice_note. It rides as a real email
    // attachment; if it cannot be resolved, the email still sends
    // and the failure is logged — never silently presented as sent.
    const stepVoiceNote = parseStepVoiceNote(step.config?.voice_note);
    let voiceAttachment: import("@/lib/email/types").EmailAttachment | undefined;
    let voiceAttachError: string | null = null;
    if (stepVoiceNote) {
      const resolved = await resolveStepVoiceAttachment(
        stepVoiceNote,
        deps.resolveVoiceAttachment
      );
      if (resolved.ok) voiceAttachment = resolved.attachment;
      else voiceAttachError = resolved.error;
    }

    const result = await adapter.sendEmail({
      workspaceId,
      to: recipient,
      subject,
      text: content,
      // Reply routing (P5 Stage C): when EMAIL_REPLY_TO is set,
      // replies land on the receiving domain and reach the Inbox;
      // unset keeps the previous behaviour (replies to EMAIL_FROM).
      replyTo: getEmailReplyTo(),
      leadId: lead.id,
      campaignId: campaign.id,
      attachments: voiceAttachment ? [voiceAttachment] : undefined,
    });

    if (result.status === "sent" || result.status === "simulated") {
      const conversationId = await store.ensureConversation(workspaceId, {
        lead_id: lead.id,
        channel: "email",
        contact_name: leadDisplayName(lead),
        contact_email: recipient,
        company: lead.company ?? null,
        subject: subject || null,
      });
      const message = await store.insertMessage({
        workspace_id: workspaceId,
        conversation_id: conversationId,
        lead_id: lead.id,
        campaign_id: campaign.id,
        channel: "email",
        direction: "outbound",
        subject,
        content,
        status: result.status === "sent" ? "sent" : "simulated",
        is_demo: store.simulated,
        provider: result.provider,
        provider_message_id: result.providerMessageId,
        idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
        sent_at: nowIso,
        // The stored path points at where the note lives (data URL in
        // demo / bucket path live) only when it was actually attached.
        ...(stepVoiceNote && voiceAttachment
          ? {
              voice_note_path:
                stepVoiceNote.source === "data"
                  ? (stepVoiceNote.dataUrl as string)
                  : (stepVoiceNote.path as string),
              voice_note_duration_sec: stepVoiceNote.durationSec,
              voice_note_language: stepVoiceNote.language,
              transcript: stepVoiceNote.transcript ?? null,
            }
          : {}),
      });
      await store.completeStepExecution(claim.id, {
        status: result.status === "sent" ? "sent" : "simulated",
        detail: result.message,
        message_id: message.id,
        provider: result.provider,
        provider_message_id: result.providerMessageId,
      });
      usage.used++;
      if (result.status === "sent") summary.sent++;
      else summary.simulated++;
      await store.appendActivity(workspaceId, {
        campaign_id: campaign.id,
        action: result.status === "sent" ? "step_sent" : "step_simulated",
        details:
          (result.status === "sent"
            ? `Step ${step.step_order} email sent to ${recipient} (provider message ID ${result.providerMessageId}).`
            : `Step ${step.step_order} email to ${recipient} simulated in Demo Mode — not actually sent.`) +
          (stepVoiceNote && voiceAttachment
            ? ` Voice note attached (${stepVoiceNote.filename}, ${stepVoiceNote.durationSec}s).`
            : ""),
      });
      if (stepVoiceNote && voiceAttachError) {
        await store.appendActivity(workspaceId, {
          campaign_id: campaign.id,
          action: "voice_note_not_attached",
          details: `Step ${step.step_order} email to ${recipient} was sent WITHOUT its voice note: ${voiceAttachError}`,
        });
      }
      await advance(store, enrollment, steps.length, nowIso, summary);
      continue;
    }

    if (result.status === "suppressed") {
      // The adapter's own fail-closed check caught a suppression the
      // signal query missed (e.g. added mid-run). Terminal: stop.
      const conversationId = await store.ensureConversation(workspaceId, {
        lead_id: lead.id,
        channel: "email",
        contact_name: leadDisplayName(lead),
        contact_email: recipient,
        company: lead.company ?? null,
        subject: subject || null,
      });
      const message = await store.insertMessage({
        workspace_id: workspaceId,
        conversation_id: conversationId,
        lead_id: lead.id,
        campaign_id: campaign.id,
        channel: "email",
        direction: "outbound",
        subject,
        content,
        status: "suppressed",
        is_demo: store.simulated,
        provider: result.provider,
        error: result.message,
        idempotency_key: stepExecutionKey(enrollment.id, step.step_order),
        sent_at: nowIso,
      });
      await store.completeStepExecution(claim.id, {
        status: "stopped",
        detail: result.message,
        message_id: message.id,
        provider: result.provider,
      });
      await store.updateEnrollment(enrollment.id, { status: "stopped" });
      summary.stoppedSuppression++;
      await store.appendActivity(workspaceId, {
        campaign_id: campaign.id,
        action: "enrollment_stopped",
        details: `${leadDisplayName(lead)}: ${result.message}`,
      });
      continue;
    }

    // not_configured / error — transient. Release the claim so the
    // step stays due; the attempt is recorded in the activity log.
    await store.releaseStepExecution(claim.id);
    summary.errors++;
    summary.log.push(
      `Step ${step.step_order} for ${recipient} not sent (${result.status}): ${result.message}`
    );
    await store.appendActivity(workspaceId, {
      campaign_id: campaign.id,
      action: "step_send_failed",
      details: `Step ${step.step_order} email to ${recipient} was NOT sent (${result.status}): ${result.message} The step remains due and will be retried by a later scan.`,
    });
  }

  // One aggregated activity entry per campaign for overlong renders
  // (WF-07): deferred + flagged, never sent truncated — the step
  // stays due until the step is edited shorter.
  for (const entry of Array.from(overlongDeferredCampaigns.values())) {
    await store.appendActivity(entry.workspaceId, {
      campaign_id: entry.campaignId,
      action: "step_deferred_overlong",
      details: `${entry.deferred} due step(s) deferred: the rendered message exceeded ${MAX_RENDERED_MESSAGE_CHARS.toLocaleString()} characters (longest ${entry.maxChars.toLocaleString()}). Nothing was sent; edit the step shorter — the steps remain due.`,
    });
    summary.log.push(
      `Campaign "${entry.name}": ${entry.deferred} step(s) deferred — rendered message over ${MAX_RENDERED_MESSAGE_CHARS.toLocaleString()} characters (longest ${entry.maxChars.toLocaleString()}).`
    );
  }

  // One aggregated activity entry per campaign for limit deferrals.
  for (const [campaignId, entry] of Array.from(overLimitCampaigns.entries())) {
    const usage = usageByWorkspace.get(entry.workspaceId);
    await store.appendActivity(entry.workspaceId, {
      campaign_id: campaignId,
      action: "step_deferred_limit",
      details: `${entry.deferred} due email send(s) deferred: the workspace reached its plan email limit (${usage?.used ?? "?"} / ${usage?.limit ?? "?"} this month, plan ${usage?.plan ?? "unknown"}). Nothing was sent; the steps remain due.`,
    });
    summary.log.push(
      `Campaign "${entry.name}": ${entry.deferred} send(s) deferred — plan email limit reached.`
    );
  }

  // One aggregated activity entry per (campaign, account, action)
  // for warm-up deferrals — same aggregation discipline as the plan
  // limit, so a capped account produces one honest entry, not a flood.
  for (const entry of Array.from(warmupDeferredCampaigns.values())) {
    const actionLabel = entry.action.replace(/_/g, " ");
    await store.appendActivity(entry.workspaceId, {
      campaign_id: entry.campaignId,
      action: "step_deferred_warmup",
      details: `${entry.deferred} due LinkedIn step(s) deferred: ${entry.accountName} is on day ${entry.day} of its warm-up program and reached today's limit of ${entry.cap} ${actionLabel}. Warm-up limit reached for today — nothing was sent; the steps remain due.`,
    });
    summary.log.push(
      `Campaign "${entry.name}": ${entry.deferred} LinkedIn step(s) deferred — warm-up limit reached for ${entry.accountName} (day ${entry.day}, ${actionLabel} cap ${entry.cap}/day).`
    );
  }

  // One aggregated activity entry per (campaign, reason) for
  // safe-sending deferrals — same discipline as above. Email
  // deferrals (WF-02) name the channel so they never read as
  // LinkedIn deferrals.
  for (const entry of Array.from(safetyDeferredCampaigns.values())) {
    const stepLabel =
      entry.channel === "email" ? "due email send(s)" : "due LinkedIn step(s)";
    const details =
      entry.reason === "outside_working_hours"
        ? `${entry.deferred} ${stepLabel} deferred: outside the workspace working hours (${entry.windowLabel}). Nothing was sent; the steps remain due.`
        : `${entry.deferred} due LinkedIn connection request(s) deferred: the workspace reached its daily connection cap (${entry.used} / ${entry.cap} today). Nothing was sent; the steps remain due.`;
    await store.appendActivity(entry.workspaceId, {
      campaign_id: entry.campaignId,
      action: "step_deferred_safety",
      details,
    });
    summary.log.push(
      entry.reason === "outside_working_hours"
        ? `Campaign "${entry.name}": ${entry.deferred} ${stepLabel} deferred — outside working hours (${entry.windowLabel}).`
        : `Campaign "${entry.name}": ${entry.deferred} LinkedIn connection request(s) deferred — daily connection cap reached (${entry.used} / ${entry.cap} today).`
    );
  }

  // One aggregated activity entry per (campaign, reason) for
  // BLOCKED LinkedIn steps (LNK-01): held, never claimed, never
  // advanced — the steps remain due until a provider connects.
  for (const entry of Array.from(blockedCampaigns.values())) {
    const details =
      entry.reason === "provider_not_connected"
        ? `${entry.deferred} due LinkedIn step(s) blocked: no authorized LinkedIn provider is connected, so nothing was sent and nothing was consumed — the steps remain due and will run once a provider is connected.`
        : entry.reason === "no_sender_account"
          ? `${entry.deferred} due LinkedIn step(s) blocked: the campaign has no LinkedIn sender account selected, so nothing was sent and nothing was consumed — the steps remain due.`
          : `${entry.deferred} due LinkedIn step(s) blocked: the "${entry.stepType}" action has no provider implementation yet, so nothing was sent and nothing was consumed — the steps remain due.`;
    await store.appendActivity(entry.workspaceId, {
      campaign_id: entry.campaignId,
      action: "step_blocked_provider",
      details,
    });
    summary.log.push(
      `Campaign "${entry.name}": ${entry.deferred} LinkedIn step(s) blocked — ${entry.reason === "provider_not_connected" ? "no LinkedIn provider connected" : entry.reason === "no_sender_account" ? "no LinkedIn sender account" : `"${entry.stepType}" has no provider implementation`}. Nothing was sent; the steps remain due.`
    );
  }

  // One aggregated activity entry per campaign for steps deferred
  // because a safety/warm-up read failed (API-04, fail-closed).
  for (const entry of Array.from(safetyCheckFailedCampaigns.values())) {
    await store.appendActivity(entry.workspaceId, {
      campaign_id: entry.campaignId,
      action: "step_deferred_safety_check",
      details: `${entry.deferred} due step(s) deferred: the safety check could not be read (${entry.error}). Nothing was sent; the steps remain due and will be retried by a later scan.`,
    });
    summary.log.push(
      `Campaign "${entry.name}": ${entry.deferred} step(s) deferred — safety check failed (${entry.error}).`
    );
  }

  summary.log.push(
    `Scanned ${summary.scanned} enrollment(s): ${summary.sent} sent, ${summary.simulated} simulated, ${summary.skippedLinkedIn} LinkedIn skipped, ${summary.blockedLinkedIn} LinkedIn blocked, ${summary.waitsExecuted} wait/condition executed, ${summary.stoppedReply + summary.stoppedSuppression + summary.stoppedMissingLead} stopped, ${summary.overLimit} over-limit deferred, ${summary.warmupDeferred} warm-up deferred, ${summary.safetyDeferred} safety deferred, ${summary.safetyCheckFailed} safety-check-failed deferred, ${summary.overlongDeferred} overlong deferred, ${summary.skippedScheduled} scheduled skipped, ${summary.errors} transient error(s).`
  );
  if (summary.safetyGateInert) {
    summary.log.push(
      "Warning: the safety gate was inert for this scan (no safety surface on the store) — working-hours and daily-cap checks did not run."
    );
  }
  return summary;
}

async function advance(
  store: ExecutorStore,
  enrollment: ExecutorEnrollment,
  totalSteps: number,
  nowIso: string,
  summary: ExecutorRunSummary
): Promise<void> {
  const next = enrollment.current_step + 1;
  const completed = next >= totalSteps;
  await store.updateEnrollment(enrollment.id, {
    current_step: next,
    last_step_at: nowIso,
    status: completed ? "completed" : "active",
  });
  if (completed) summary.completedEnrollments++;
}
