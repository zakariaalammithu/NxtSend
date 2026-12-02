/**
 * Sequence executor — types.
 *
 * The executor advances campaign enrollments one step at a time
 * (driven by the `follow_up_due` background job in live mode, and by
 * an in-app runner against the demo store in Demo Mode). It is built
 * around an ExecutorStore so the whole decision engine is testable
 * with in-memory fakes — no database, no network.
 *
 * Honesty rules baked into the model:
 *  - A step outcome of "sent" exists ONLY with a provider message ID
 *    returned by a provider adapter (the email adapter enforces
 *    suppression before any provider call and fails closed; the
 *    LinkedIn adapter dispatches only when its state is "connected").
 *  - LinkedIn steps with no connected provider are BLOCKED: no
 *    claim, no execution row, no advance, no counter touch — the
 *    step stays due and the scan records one aggregated
 *    `step_blocked_provider` activity entry per campaign.
 *  - In Demo Mode every record is flagged `simulated`.
 */

import type {
  CampaignStep,
  CampaignType,
  Lead,
  PlanType,
  StepType,
  WarmupHistoryEntry,
} from "@/types";
import type { InboxMessage, InsertMessageInput } from "@/lib/data/inbox";
import type { SafetySettings } from "@/lib/data/safety-settings";
import type {
  AccountWarmupState,
  WarmupProgramPatch,
  WarmupUsageCounts,
} from "@/lib/linkedin/warmup";

export type StepChannel = "email" | "linkedin" | "none";

export type StepExecutionStatus =
  | "sending"
  | "sent"
  | "simulated"
  | "skipped"
  | "stopped"
  | "executed"
  | "failed"
  /**
   * LNK-01/LNK-18: a step held because its provider is unavailable
   * (or the action has no adapter capability). "blocked" is a
   * first-class status in the type system and in migration 039's
   * CHECK constraint — it is recorded on execution rows only when a
   * provider dispatch was attempted and refused; the no-provider
   * blocked path in the executor writes NO execution row at all.
   */
  | "blocked";

export interface ExecutorEnrollment {
  id: string;
  workspace_id: string;
  campaign_id: string;
  lead_id: string;
  status: string;
  current_step: number;
  enrolled_at: string;
  last_step_at: string | null;
}

export interface ExecutorCampaign {
  id: string;
  workspace_id: string;
  name: string;
  type: CampaignType;
  status: string;
  /**
   * WF-17: scheduled start (migration 041). The executor skips the
   * campaign while this is in the future, even when status is
   * already "active" (rows created before the `scheduled` status
   * existed, or activated early by hand).
   */
  scheduled_start_at?: string | null;
  /**
   * The campaign's connected accounts (migration 011). Optional so
   * older fakes keep compiling — both real stores always set them.
   * The warm-up gate resolves the LinkedIn sender from
   * `sender_account_id`; claim rows attribute executions to the
   * account of the step's channel.
   */
  sender_account_id?: string | null;
  email_account_id?: string | null;
}

export interface StepExecutionRecord {
  id: string;
  workspace_id: string;
  campaign_id: string;
  enrollment_id: string;
  lead_id: string;
  step_order: number;
  step_type: StepType;
  channel: StepChannel;
  status: StepExecutionStatus;
  detail: string;
  /**
   * The connected account this execution is attributed to (migration
   * 020), filled at claim time from the campaign's sender account for
   * the step's channel. Warm-up usage counters derive from this.
   * Null for non-account steps (wait/condition) and pre-020 rows.
   */
  account_id: string | null;
  message_id: string | null;
  provider: string | null;
  provider_message_id: string | null;
  idempotency_key: string;
  simulated: boolean;
  created_at: string;
  updated_at: string;
}

export interface ClaimStepExecutionInput {
  workspace_id: string;
  campaign_id: string;
  enrollment_id: string;
  lead_id: string;
  step_order: number;
  step_type: StepType;
  channel: StepChannel;
  /** Account attribution for the claim row (migration 020). */
  account_id: string | null;
  idempotency_key: string;
  simulated: boolean;
}

export interface LeadSignals {
  /** ISO timestamp of the lead's first inbound reply at/after enrollment. */
  repliedAt: string | null;
  /**
   * Why the lead's email is on the workspace suppression list
   * ("bounced" / "complained" / "unsubscribed" / other), or null when
   * the address is not suppressed.
   */
  suppressionReason: string | null;
}

/**
 * WF-14: scope for reply detection — the enrollment's campaign, and
 * the channel of the step being decided where meaningful. A reply to
 * ANOTHER campaign (or on another channel) must not stop this
 * enrollment's sequence.
 */
export interface LeadSignalScope {
  campaignId?: string;
  channel?: "email" | "linkedin";
}

/**
 * The sender identity behind the {my_*} template variables, resolved
 * from the campaign's connected account for a channel (migration 011).
 */
export interface SenderIdentity {
  firstName?: string;
  lastName?: string;
  jobTitle?: string;
  companyName?: string;
}

export interface ExecutorStore {
  /** True for the Demo Mode store — every record is labelled simulated. */
  readonly simulated: boolean;
  /**
   * Optional: resolves the sender identity for a campaign's connected
   * account on the given channel (campaigns.sender_account_id for
   * LinkedIn, email_account_id for email). Stores that cannot resolve
   * it (or campaigns without an account) return null — the {my_*}
   * variables then render their template fallback/empty, exactly as
   * before the accounts model existed.
   */
  getSenderIdentity?(
    workspaceId: string,
    campaignId: string,
    channel: "linkedin" | "email"
  ): Promise<SenderIdentity | null>;
  /**
   * Optional (warm-up gate): the sender account's warm-up program
   * state. Stores that cannot resolve it return null and the gate
   * stays inert — warm-up is an additional throttle, never a
   * prerequisite for the pre-existing behaviour.
   */
  getAccountWarmupState?(
    workspaceId: string,
    accountId: string
  ): Promise<AccountWarmupState | null>;
  /**
   * Optional (warm-up gate): today's counted LinkedIn usage for one
   * account (UTC day from `dayStartIso`). Same counter the Accounts
   * panel renders, so the two can never disagree. Called at most
   * once per (account, scan) by the core.
   */
  countLinkedInActionsToday?(
    workspaceId: string,
    accountId: string,
    dayStartIso: string
  ): Promise<WarmupUsageCounts>;
  /**
   * Optional: persists a warm-up program transition computed by the
   * engine — used by the gate for LAZY GRADUATION (a warming program
   * whose schedule elapsed is recorded graduated, with its history
   * entry, the first time the gate observes it). Best-effort:
   * implementations swallow their own errors and the run continues.
   */
  persistWarmupTransition?(
    workspaceId: string,
    accountId: string,
    patch: WarmupProgramPatch,
    entryState: AccountWarmupState,
    entry: WarmupHistoryEntry
  ): Promise<void>;
  /**
   * Optional (safety gate): the workspace's safe-sending limits
   * (migration 022). Returns null when there is no stored row or
   * the row cannot be read — the gate then applies the built-in
   * defaults (cap 15, 09:00–18:00, Mon–Fri, ramp-up on). Stores
   * without this method (and without
   * `countLinkedInConnectionsToday`) leave the safety gate inert —
   * the gate is an additional throttle, never a prerequisite for
   * the pre-existing behaviour.
   */
  getSafetySettings?(
    workspaceId: string
  ): Promise<SafetySettings | null>;
  /**
   * Optional (safety gate): the workspace's counted LinkedIn
   * connection requests for the UTC day from `dayStartIso` — the
   * counter the daily connection cap binds against. Live counts
   * status='sent' only (real sends); demo counts dispatch attempts
   * (sent / simulated / skipped), the same split as the warm-up
   * counters. Called at most once per (workspace, scan) by the
   * core.
   */
  countLinkedInConnectionsToday?(
    workspaceId: string,
    dayStartIso: string
  ): Promise<number>;
  /**
   * Optional (LNK-06): the account's counted REAL LinkedIn sends
   * (status 'sent', all time). The executor uses it to gate lazy
   * warm-up graduation: a program graduates only after ≥1 real send.
   * Stores without it report no count and the executor does not lazy
   * -graduate (fail-closed); demo counts dispatched demo sends
   * (sent/simulated) since demo never sends for real.
   */
  countLinkedInSentTotal?(
    workspaceId: string,
    accountId: string
  ): Promise<number>;
  /**
   * Optional (PERF-01): batch campaign fetch for the enrollment set
   * — one query for many ids instead of one per enrollment. Stores
   * without it fall back to per-enrollment `getCampaign`.
   */
  getCampaignsByIds?(
    workspaceId: string,
    campaignIds: string[]
  ): Promise<Map<string, ExecutorCampaign>>;
  /**
   * Optional (PERF-01): batch lead fetch for the enrollment set.
   * Stores without it fall back to per-enrollment `getLead`.
   */
  getLeadsByIds?(
    workspaceId: string,
    leadIds: string[]
  ): Promise<Map<string, Lead>>;
  /**
   * Enrollments that may have a due step: status pending/active and
   * their campaign is active. Time-based due filtering happens in the
   * executor core (pure, tested), not here.
   */
  listEnrollments(
    workspaceId: string | null,
    limit: number,
    /**
     * WF-13: page offset. executeDueSteps pages through ALL
     * enrollments (limit-sized pages) instead of inspecting only
     * the first `limit` rows and starving the rest forever.
     */
    offset?: number
  ): Promise<ExecutorEnrollment[]>;
  getCampaign(
    workspaceId: string,
    campaignId: string
  ): Promise<ExecutorCampaign | null>;
  getSteps(campaignId: string): Promise<CampaignStep[]>;
  getLead(workspaceId: string, leadId: string): Promise<Lead | null>;
  getLeadSignals(
    workspaceId: string,
    lead: Lead,
    enrolledAt: string,
    /** WF-14: scope the reply signal to the enrollment's campaign/channel. */
    scope?: LeadSignalScope
  ): Promise<LeadSignals>;
  getWorkspacePlan(workspaceId: string): Promise<PlanType>;
  /** Outbound email messages recorded in the current month period. */
  countEmailsThisMonth(
    workspaceId: string,
    periodStartIso: string
  ): Promise<number>;
  /**
   * Inserts the at-most-once claim row for (enrollment, step_order).
   * Returns null when a row already exists — the step was claimed or
   * executed before and must not run again.
   */
  claimStepExecution(
    input: ClaimStepExecutionInput
  ): Promise<StepExecutionRecord | null>;
  completeStepExecution(
    id: string,
    patch: Partial<
      Pick<
        StepExecutionRecord,
        "status" | "detail" | "message_id" | "provider" | "provider_message_id"
      >
    >
  ): Promise<void>;
  /** Deletes a claim after a TRANSIENT failure so the step stays due. */
  releaseStepExecution(id: string): Promise<void>;
  /** Find-or-create the (lead, channel) conversation used for message records. */
  ensureConversation(
    workspaceId: string,
    input: {
      lead_id: string;
      channel: "email" | "linkedin";
      contact_name: string;
      contact_email: string;
      company: string | null;
      subject: string | null;
    }
  ): Promise<string>;
  insertMessage(
    input: InsertMessageInput & { campaign_id?: string | null }
  ): Promise<InboxMessage>;
  updateEnrollment(
    enrollmentId: string,
    patch: {
      status?: string;
      current_step?: number;
      last_step_at?: string | null;
    }
  ): Promise<void>;
  appendActivity(
    workspaceId: string,
    entry: { campaign_id: string | null; action: string; details: string }
  ): Promise<void>;
}

export interface ExecutorRunSummary {
  /** Enrollments inspected (in active campaigns). */
  scanned: number;
  /** Enrollments whose next step was due and got a terminal decision. */
  due: number;
  sent: number;
  simulated: number;
  skippedLinkedIn: number;
  /**
   * LNK-01: LinkedIn steps held because no provider is connected
   * (or the step type has no adapter capability). Blocked — NOT
   * claimed, NOT executed; the steps remain due.
   */
  blockedLinkedIn: number;
  skippedNoEmail: number;
  waitsExecuted: number;
  stoppedReply: number;
  stoppedSuppression: number;
  stoppedMissingLead: number;
  /** Sends deferred because the workspace hit its plan email limit. */
  overLimit: number;
  /**
   * LinkedIn steps deferred because the sender account's warm-up
   * program hit today's effective cap for that action. Deferred —
   * NOT claimed, NOT executed; the steps remain due.
   */
  warmupDeferred: number;
  /**
   * LinkedIn steps deferred by the safe-sending gate: outside the
   * workspace working-hours window, or over the effective daily
   * connection cap. Deferred — NOT claimed, NOT executed; the steps
   * remain due.
   */
  safetyDeferred: number;
  /** Steps already claimed/executed by an earlier run (idempotency). */
  alreadyClaimed: number;
  /**
   * WF-07: steps deferred because the RENDERED message exceeded
   * MAX_RENDERED_MESSAGE_CHARS. Deferred + flagged, never sent
   * truncated; the step stays due until the step is edited shorter.
   */
  overlongDeferred: number;
  /**
   * WF-17: enrollments skipped because their campaign is scheduled
   * for a future start (status "scheduled", or an active campaign
   * whose scheduled_start_at is still ahead). The step stays due.
   */
  skippedScheduled: number;
  /** Transient failures (provider error / not configured) — step stays due. */
  errors: number;
  /**
   * API-04: steps deferred because a safety/warm-up read failed.
   * Fail-closed: the step was NOT claimed or skipped, and the error
   * is logged — a transient DB error never silently disables the
   * safety gate for a scan.
   */
  safetyCheckFailed: number;
  /**
   * LNK-15: true when the store has no safety surface in a live
   * (non-demo) run, so the working-hours / daily-cap gate is inert.
   * The run summary warns about it; the scan still proceeds.
   */
  safetyGateInert: boolean;
  /** Enrollments that finished their final step in this run. */
  completedEnrollments: number;
  log: string[];
}

export function emptyRunSummary(): ExecutorRunSummary {
  return {
    scanned: 0,
    due: 0,
    sent: 0,
    simulated: 0,
    skippedLinkedIn: 0,
    blockedLinkedIn: 0,
    skippedNoEmail: 0,
    waitsExecuted: 0,
    stoppedReply: 0,
    stoppedSuppression: 0,
    stoppedMissingLead: 0,
    overLimit: 0,
    warmupDeferred: 0,
    safetyDeferred: 0,
    alreadyClaimed: 0,
    overlongDeferred: 0,
    skippedScheduled: 0,
    errors: 0,
    safetyCheckFailed: 0,
    safetyGateInert: false,
    completedEnrollments: 0,
    log: [],
  };
}

/** Deterministic per-step idempotency key (claim row + message row). */
export function stepExecutionKey(enrollmentId: string, stepOrder: number): string {
  return `step:${enrollmentId}:${stepOrder}`;
}
