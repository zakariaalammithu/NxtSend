/**
 * LNK-01 blocked-state tests — the executor's LinkedIn branch with
 * no provider, a fake connected provider, and the launch guard.
 *
 * The 7 cases come from docs/REPAIR_ISSUE_INVENTORY.md (LNK-01):
 *  1. 3-scan blocked stability
 *  2. mixed-sequence wait (timing from the last REAL execution)
 *  3. provider-connects-mid-test
 *  4. warm-up cap for real sends only
 *  5. launch guard
 *  6. warm-up graduation requires a real send (LNK-06)
 *  7. inbox LinkedIn refusal creates no message row (422 mapping)
 *
 * The fake store mirrors the claim semantics of the real stores.
 * The default run (no `linkedinAdapter` passed) uses the real
 * `createLinkedInAdapter()` — the NotConfigured implementation — so
 * these tests prove the production default blocks, not a test double.
 */

import { describe, it, expect } from "vitest";
import { executeDueSteps } from "../core";
import type {
  ClaimStepExecutionInput,
  ExecutorCampaign,
  ExecutorEnrollment,
  ExecutorStore,
  StepExecutionRecord,
} from "../types";
import type { CampaignStep, Lead, PlanType, WarmupHistoryEntry } from "@/types";
import type { InboxMessage, InsertMessageInput } from "@/lib/data/inbox";
import type {
  EmailProviderAdapter,
  SendEmailInput,
  SendEmailResult,
} from "@/lib/email/types";
import type { ProviderState } from "@/lib/env";
import type {
  LinkedInActionResult,
  LinkedInCapabilities,
  LinkedInEngagementInput,
  LinkedInProviderAdapter,
} from "@/lib/linkedin";
import {
  emptyWarmupUsage,
  startTransition,
  type AccountWarmupState,
  type WarmupProgramPatch,
  type WarmupUsageCounts,
} from "@/lib/linkedin/warmup";
import { DEFAULT_WARMUP_LIMITS } from "@/lib/data/audience-source";
import { createMemoryStorage, setDemoStorage } from "@/lib/data/demo-store";
import { DEMO_WORKSPACE_ID } from "@/lib/data/workspace";
import {
  assertLinkedInLaunchAllowed,
  createCampaignsRepository,
} from "@/lib/data/campaigns";
import { createInboxRepository } from "@/lib/data/inbox";
import { sendInboxReply } from "@/lib/inbox/reply";

const WS = "ws_1";
const NOW = new Date("2026-10-19T10:00:00.000Z");
const DAY = 86_400_000;
const daysBefore = (n: number) => new Date(NOW.getTime() - n * DAY);
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const ACCOUNT = "acc_li";

function makeLead(id: string): Lead {
  return {
    id,
    workspace_id: WS,
    first_name: "Sarah",
    last_name: "Chen",
    email: `${id}@acme.test`,
    company: "Acme",
    job_title: "VP Sales",
    status: "new",
    tags: [],
    custom_fields: {},
    created_at: hoursAgo(100),
  };
}

function makeStep(partial: Partial<CampaignStep> = {}): CampaignStep {
  return {
    id: `step_${partial.step_order ?? 0}`,
    campaign_id: "camp_1",
    step_order: 0,
    step_type: "connection_request",
    delay_hours: 0,
    subject: "",
    content: "Hi {{first_name}}",
    config: {},
    ...partial,
  };
}

function warmingState(
  partial: Partial<AccountWarmupState> = {},
  preset: "conservative" | "balanced" = "conservative",
  startedAt: Date = NOW
): AccountWarmupState {
  const t = startTransition(preset, startedAt, null);
  return {
    accountId: ACCOUNT,
    displayName: "Alex Vance",
    enabled: true,
    status: "warming",
    preset,
    schedule: t.patch.schedule ?? null,
    overrides: null,
    startedAt: startedAt.toISOString(),
    pausedAt: null,
    pausedMs: 0,
    graduatedAt: null,
    dailyLimits: { ...DEFAULT_WARMUP_LIMITS },
    history: [t.entry],
    ...partial,
  };
}

class FakeEmailAdapter implements EmailProviderAdapter {
  readonly provider = "fake-provider";
  calls: SendEmailInput[] = [];
  getState(): ProviderState {
    return "connected";
  }
  async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
    this.calls.push(input);
    return {
      status: "sent",
      provider: "fake-provider",
      providerMessageId: "provider_msg_1",
      message: "Email accepted by provider (message ID provider_msg_1).",
    };
  }
}

/** Fake CONNECTED LinkedIn adapter: message + connection dispatch. */
class FakeLinkedInAdapter implements LinkedInProviderAdapter {
  readonly provider = "fake-linkedin";
  readonly providerLabel = "Fake LinkedIn (test)";
  calls: Array<{ kind: string; input: unknown }> = [];
  getState(): ProviderState {
    return "connected";
  }
  getCapabilities(): LinkedInCapabilities {
    return {
      connection_request: true,
      linkedin_message: true,
      like_post: false,
      view_profile: false,
      endorse_skills: false,
    };
  }
  private ok(): LinkedInActionResult {
    return {
      ok: true,
      providerMessageId: "li_msg_1",
      message: "LinkedIn action accepted by provider (message ID li_msg_1).",
    };
  }
  async sendMessage(input: unknown) {
    this.calls.push({ kind: "message", input });
    return this.ok();
  }
  async sendConnectionRequest(input: unknown) {
    this.calls.push({ kind: "connection_request", input });
    return this.ok();
  }
  async likePost(_input: LinkedInEngagementInput): Promise<LinkedInActionResult> {
    return {
      ok: false,
      state: "configuration_required",
      code: "provider_not_configured",
      message: "This LinkedIn action has no provider implementation yet.",
    };
  }
  async viewProfile(_input: LinkedInEngagementInput): Promise<LinkedInActionResult> {
    return {
      ok: false,
      state: "configuration_required",
      code: "provider_not_configured",
      message: "This LinkedIn action has no provider implementation yet.",
    };
  }
  async endorseSkills(_input: LinkedInEngagementInput): Promise<LinkedInActionResult> {
    return {
      ok: false,
      state: "configuration_required",
      code: "provider_not_configured",
      message: "This LinkedIn action has no provider implementation yet.",
    };
  }
  async getAccountHealth(account: {
    id: string;
    auth_status: "ok" | "needs_reconnect" | "expired" | "error" | "not_connected";
    last_sync_at: string | null;
    last_error: string | null;
  }) {
    return {
      accountId: account.id,
      authStatus: account.auth_status,
      lastSyncAt: account.last_sync_at,
      lastError: account.last_error,
      verifiedLive: true,
      detail: "Fake provider health.",
    };
  }
}

class FakeStore implements ExecutorStore {
  readonly simulated = false;
  enrollments: ExecutorEnrollment[] = [];
  campaigns = new Map<string, ExecutorCampaign>();
  stepsByCampaign = new Map<string, CampaignStep[]>();
  leads = new Map<string, Lead>();
  claims = new Map<string, StepExecutionRecord>();
  claimInputs: ClaimStepExecutionInput[] = [];
  activities: Array<{ campaign_id: string | null; action: string; details: string }> = [];
  warmupStates = new Map<string, AccountWarmupState>();
  baseUsage = new Map<string, WarmupUsageCounts>();
  sentTotal = 0;
  countCalls = 0;
  persisted: Array<{ accountId: string; patch: WarmupProgramPatch; entry: WarmupHistoryEntry }> = [];
  private seq = 0;

  async listEnrollments() {
    return this.enrollments;
  }
  async getCampaign(_ws: string, campaignId: string) {
    return this.campaigns.get(campaignId) ?? null;
  }
  async getSteps(campaignId: string) {
    return this.stepsByCampaign.get(campaignId) ?? [];
  }
  async getLead(_ws: string, leadId: string) {
    return this.leads.get(leadId) ?? null;
  }
  async getLeadSignals() {
    return { repliedAt: null, suppressionReason: null };
  }
  async getWorkspacePlan(): Promise<PlanType> {
    return "growth";
  }
  async countEmailsThisMonth() {
    return 0;
  }
  async claimStepExecution(
    input: ClaimStepExecutionInput
  ): Promise<StepExecutionRecord | null> {
    this.claimInputs.push(input);
    if (this.claims.has(input.idempotency_key)) return null;
    const record: StepExecutionRecord = {
      id: `exec_${++this.seq}`,
      workspace_id: input.workspace_id,
      campaign_id: input.campaign_id,
      enrollment_id: input.enrollment_id,
      lead_id: input.lead_id,
      step_order: input.step_order,
      step_type: input.step_type,
      channel: input.channel,
      status: "sending",
      detail: "",
      account_id: input.account_id,
      message_id: null,
      provider: null,
      provider_message_id: null,
      idempotency_key: input.idempotency_key,
      simulated: input.simulated,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    };
    this.claims.set(input.idempotency_key, record);
    return record;
  }
  async completeStepExecution(
    id: string,
    patch: Partial<Pick<StepExecutionRecord, "status" | "detail" | "message_id" | "provider" | "provider_message_id">>
  ) {
    for (const rec of Array.from(this.claims.values())) {
      if (rec.id === id) Object.assign(rec, patch);
    }
  }
  async releaseStepExecution(id: string) {
    for (const [key, rec] of Array.from(this.claims.entries())) {
      if (rec.id === id) this.claims.delete(key);
    }
  }
  async ensureConversation() {
    return "conv_1";
  }
  async insertMessage(
    input: InsertMessageInput & { campaign_id?: string | null }
  ): Promise<InboxMessage> {
    return { id: "msg_1", ...input } as unknown as InboxMessage;
  }
  async updateEnrollment(
    enrollmentId: string,
    patch: { status?: string; current_step?: number; last_step_at?: string | null }
  ) {
    const e = this.enrollments.find((x) => x.id === enrollmentId);
    if (e) Object.assign(e, patch);
  }
  async appendActivity(
    _ws: string,
    entry: { campaign_id: string | null; action: string; details: string }
  ) {
    this.activities.push(entry);
  }
  async getAccountWarmupState(_ws: string, accountId: string) {
    return this.warmupStates.get(accountId) ?? null;
  }
  async countLinkedInActionsToday(
    _ws: string,
    accountId: string,
    dayStartIso: string
  ): Promise<WarmupUsageCounts> {
    this.countCalls++;
    const counts = { ...(this.baseUsage.get(accountId) ?? emptyWarmupUsage()) };
    for (const rec of Array.from(this.claims.values())) {
      if (rec.account_id !== accountId || rec.channel !== "linkedin") continue;
      if (rec.created_at < dayStartIso) continue;
      if (rec.status === "sending") continue;
      const action =
        rec.step_type === "connection_request"
          ? "connection_requests"
          : rec.step_type === "linkedin_message"
            ? "messages"
            : null;
      if (action) counts[action] += 1;
    }
    return counts;
  }
  async countLinkedInSentTotal(_ws: string, _accountId: string) {
    return this.sentTotal;
  }
  async persistWarmupTransition(
    _ws: string,
    accountId: string,
    patch: WarmupProgramPatch,
    entryState: AccountWarmupState,
    entry: WarmupHistoryEntry
  ) {
    this.persisted.push({ accountId, patch, entry });
    const state = this.warmupStates.get(accountId);
    if (state) {
      if (patch.status !== undefined) state.status = patch.status;
      if (patch.graduatedAt !== undefined) state.graduatedAt = patch.graduatedAt;
      state.history = [...entryState.history, entry];
    }
  }
}

function setup(opts: {
  steps?: CampaignStep[];
  state?: AccountWarmupState | null;
  baseConnections?: number;
  enrollmentCount?: number;
  enrolledAt?: string;
} = {}) {
  const store = new FakeStore();
  const campaign: ExecutorCampaign = {
    id: "camp_1",
    workspace_id: WS,
    name: "Blocked campaign",
    type: "linkedin",
    status: "active",
    sender_account_id: ACCOUNT,
    email_account_id: "acc_em",
  };
  store.campaigns.set(campaign.id, campaign);
  store.stepsByCampaign.set(
    "camp_1",
    opts.steps ?? [makeStep({ step_type: "connection_request" })]
  );
  const n = opts.enrollmentCount ?? 1;
  for (let i = 1; i <= n; i++) {
    store.leads.set(`lead_${i}`, makeLead(`lead_${i}`));
    store.enrollments.push({
      id: `enr_${i}`,
      workspace_id: WS,
      campaign_id: "camp_1",
      lead_id: `lead_${i}`,
      status: "active",
      current_step: 0,
      enrolled_at: opts.enrolledAt ?? hoursAgo(2),
      last_step_at: null,
    });
  }
  if (opts.state !== null) {
    store.warmupStates.set(ACCOUNT, opts.state ?? warmingState());
  }
  if (opts.baseConnections !== undefined) {
    store.baseUsage.set(ACCOUNT, {
      ...emptyWarmupUsage(),
      connection_requests: opts.baseConnections,
    });
  }
  return { store, email: new FakeEmailAdapter(), linkedin: new FakeLinkedInAdapter() };
}

describe("LNK-01 — blocked LinkedIn steps", () => {
  it("case 1: 3 scans with no provider — current_step 0, 0 execution rows, enrollment still active", async () => {
    const { store, email } = setup({
      steps: [
        makeStep({ step_order: 0, step_type: "connection_request" }),
        makeStep({ step_order: 1, step_type: "linkedin_message", delay_hours: 24 }),
      ],
    });
    for (let scan = 0; scan < 3; scan++) {
      const summary = await executeDueSteps(
        { store, adapter: email, now: new Date(NOW.getTime() + scan * DAY) },
        { workspaceId: WS }
      );
      expect(summary.blockedLinkedIn).toBe(1);
      expect(summary.sent).toBe(0);
      expect(summary.skippedLinkedIn).toBe(0);
      expect(summary.due).toBe(1);
    }
    expect(store.claims.size).toBe(0);
    expect(store.claimInputs).toHaveLength(0);
    const enrollment = store.enrollments[0];
    expect(enrollment.current_step).toBe(0);
    expect(enrollment.status).toBe("active");
    expect(enrollment.last_step_at).toBeNull();
    // One aggregated blocked entry per campaign per scan — not a flood.
    expect(
      store.activities.filter((a) => a.action === "step_blocked_provider")
    ).toHaveLength(3);
    expect(
      store.activities.filter((a) => a.action === "step_blocked_provider")[0]
        .details
    ).toContain("remain due");
  });

  it("case 2: mixed sequence — the email step's delay is measured from the last REAL execution, not a blocked scan", async () => {
    const enrolledAt = hoursAgo(2);
    const { store, email, linkedin } = setup({
      steps: [
        makeStep({ step_order: 0, step_type: "linkedin_message", delay_hours: 0 }),
        makeStep({
          step_order: 1,
          step_type: "email",
          delay_hours: 24,
          subject: "Follow-up",
          content: "Hi {{first_name}}",
        }),
      ],
      enrolledAt,
    });
    const enrollment = store.enrollments[0];
    // Provider absent for 10 days: blocked every scan, timing untouched.
    for (const day of [0, 5, 10]) {
      const summary = await executeDueSteps(
        { store, adapter: email, now: new Date(NOW.getTime() + day * DAY) },
        { workspaceId: WS }
      );
      expect(summary.blockedLinkedIn).toBe(1);
      expect(enrollment.last_step_at).toBeNull();
      expect(enrollment.current_step).toBe(0);
    }
    // Provider connects on day 10: the LinkedIn step dispatches.
    const connectedAt = new Date(NOW.getTime() + 10 * DAY);
    const connected = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: linkedin, now: connectedAt },
      { workspaceId: WS }
    );
    expect(connected.sent).toBe(1);
    expect(enrollment.current_step).toBe(1);
    expect(enrollment.last_step_at).toBe(connectedAt.toISOString());
    // 23h later the email step is NOT due: its 24h delay runs from
    // the real LinkedIn send, not from enrollment (10 days ago).
    const tooEarly = await executeDueSteps(
      {
        store,
        adapter: email,
        linkedinAdapter: linkedin,
        now: new Date(connectedAt.getTime() + 23 * 3_600_000),
      },
      { workspaceId: WS }
    );
    expect(tooEarly.due).toBe(0);
    expect(email.calls).toHaveLength(0);
    // 25h after the real send it is due and sends.
    const due = await executeDueSteps(
      {
        store,
        adapter: email,
        linkedinAdapter: linkedin,
        now: new Date(connectedAt.getTime() + 25 * 3_600_000),
      },
      { workspaceId: WS }
    );
    expect(due.sent).toBe(1);
    expect(email.calls).toHaveLength(1);
    expect(enrollment.status).toBe("completed");
  });

  it("case 3: provider connects mid-test — step 1 dispatches and advances exactly once", async () => {
    const { store, email, linkedin } = setup();
    const enrollment = store.enrollments[0];
    const blocked = await executeDueSteps(
      { store, adapter: email, now: NOW },
      { workspaceId: WS }
    );
    expect(blocked.blockedLinkedIn).toBe(1);
    expect(store.claims.size).toBe(0);

    const connected = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: linkedin, now: NOW },
      { workspaceId: WS }
    );
    expect(connected.sent).toBe(1);
    expect(linkedin.calls).toHaveLength(1);
    expect(linkedin.calls[0].kind).toBe("connection_request");
    expect(enrollment.current_step).toBe(1);
    expect(enrollment.status).toBe("completed");
    const claim = Array.from(store.claims.values())[0];
    expect(claim.status).toBe("sent");
    expect(claim.provider_message_id).toBe("li_msg_1");

    // A third scan sends nothing again (at-most-once).
    const again = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: linkedin, now: NOW },
      { workspaceId: WS }
    );
    expect(again.sent).toBe(0);
    expect(linkedin.calls).toHaveLength(1);
  });

  it("case 4: warming account, cap 5, base 3, 4 enrollments, no provider — all blocked, 0 deferred, counter still 3", async () => {
    const { store, email } = setup({
      baseConnections: 3,
      enrollmentCount: 4,
    });
    const first = await executeDueSteps(
      { store, adapter: email, now: NOW },
      { workspaceId: WS }
    );
    expect(first.blockedLinkedIn).toBe(4);
    expect(first.warmupDeferred).toBe(0);
    expect(first.safetyDeferred).toBe(0);
    expect(store.claims.size).toBe(0);
    // The warm-up counter was never even consulted: blocked runs
    // before the gate, so no dispatch could have consumed budget.
    expect(store.countCalls).toBe(0);
    expect(store.baseUsage.get(ACCOUNT)?.connection_requests).toBe(3);

    const second = await executeDueSteps(
      { store, adapter: email, now: NOW },
      { workspaceId: WS }
    );
    expect(second.blockedLinkedIn).toBe(4);
    expect(second.warmupDeferred).toBe(0);
    expect(store.baseUsage.get(ACCOUNT)?.connection_requests).toBe(3);
  });

  it("case 5: launch guard — LinkedIn campaign refused, email-only activates, connected provider allows", async () => {
    // Pure guard first: the provider state is injectable because no
    // real "connected" state exists in this build.
    expect(() =>
      assertLinkedInLaunchAllowed([{ step_type: "connection_request" }], "connected")
    ).not.toThrow();
    expect(() =>
      assertLinkedInLaunchAllowed(
        [{ step_type: "connection_request" }],
        "configuration_required"
      )
    ).toThrow("linkedin_provider_required");
    expect(() =>
      assertLinkedInLaunchAllowed([{ step_type: "email" }], "demo")
    ).not.toThrow();

    // Repository level (demo backend, in-memory storage).
    setDemoStorage(createMemoryStorage());
    const repo = createCampaignsRepository("demo");
    const linkedinCampaign = await repo.createCampaign(DEMO_WORKSPACE_ID, {
      name: "LinkedIn launch test",
      type: "linkedin",
      status: "draft",
      steps: [
        { step_type: "connection_request", delay_hours: 0, content: "Hi" },
      ],
    });
    await expect(
      repo.setCampaignStatus(DEMO_WORKSPACE_ID, linkedinCampaign.id, "active")
    ).rejects.toThrow("linkedin_provider_required");
    expect(
      (await repo.getCampaign(DEMO_WORKSPACE_ID, linkedinCampaign.id))?.status
    ).toBe("draft");

    const emailCampaign = await repo.createCampaign(DEMO_WORKSPACE_ID, {
      name: "Email launch test",
      type: "email",
      status: "draft",
      steps: [{ step_type: "email", delay_hours: 0, content: "Hi" }],
    });
    await repo.setCampaignStatus(DEMO_WORKSPACE_ID, emailCampaign.id, "active");
    expect(
      (await repo.getCampaign(DEMO_WORKSPACE_ID, emailCampaign.id))?.status
    ).toBe("active");
  });

  it("case 6 (LNK-06): a program with zero real sends never graduates on wall-clock alone", async () => {
    // Conservative started 22 days ago (21-day schedule elapsed).
    const state = warmingState({}, "conservative", daysBefore(22));
    const { store, email, linkedin } = setup({ state });
    expect(store.sentTotal).toBe(0);
    const blocked = await executeDueSteps(
      { store, adapter: email, now: NOW },
      { workspaceId: WS }
    );
    expect(blocked.blockedLinkedIn).toBe(1);
    // No graduation was persisted; the stored program stays warming.
    expect(store.persisted).toHaveLength(0);
    expect(store.warmupStates.get(ACCOUNT)?.status).toBe("warming");

    // With real sends behind it, the same elapsed program graduates
    // on the next connected scan.
    store.sentTotal = 3;
    const connected = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: linkedin, now: NOW },
      { workspaceId: WS }
    );
    expect(connected.sent).toBe(1);
    expect(store.persisted).toHaveLength(1);
    expect(store.persisted[0].patch.status).toBe("graduated");
    expect(store.warmupStates.get(ACCOUNT)?.status).toBe("graduated");
  });

  it("case 7: LinkedIn inbox reply is refused and creates no message row (HTTP 422 in the route)", async () => {
    setDemoStorage(createMemoryStorage());
    const repo = createInboxRepository("demo");
    const { conversations } = await repo.listConversations(DEMO_WORKSPACE_ID);
    const linkedinConv = conversations.find((c) => c.channel === "linkedin");
    expect(linkedinConv).toBeDefined();
    const before = await repo.getThread(DEMO_WORKSPACE_ID, linkedinConv!.id);
    const beforeCount = before?.messages.length ?? 0;

    const adapter = new FakeEmailAdapter();
    const outcome = await sendInboxReply(
      { repo, adapter },
      {
        workspaceId: DEMO_WORKSPACE_ID,
        conversationId: linkedinConv!.id,
        content: "Hello from NxtSend",
        idempotencyKey: "k-linkedin-blocked",
      }
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("linkedin_unavailable");
      // No attempt row was persisted for the refused reply.
      expect(outcome.message).toBeNull();
    }
    expect(adapter.calls).toHaveLength(0);
    const after = await repo.getThread(DEMO_WORKSPACE_ID, linkedinConv!.id);
    expect(after?.messages.length).toBe(beforeCount);
    // The API route maps this code to HTTP 422 (route.ts code map).
  });
});

describe("LNK-01 — blocked path never touches budgets or timing", () => {
  it("a provider refusal after claiming releases the claim so the step stays due", async () => {
    const { store, email, linkedin } = setup();
    // Connected at the check, then the adapter refuses.
    const refusing: LinkedInProviderAdapter = {
      ...linkedin,
      provider: "fake-linkedin",
      providerLabel: "Fake LinkedIn (test)",
      getState: () => "connected" as const,
      getCapabilities: () => linkedin.getCapabilities(),
      sendMessage: async () => ({
        ok: false as const,
        state: "error" as const,
        code: "provider_error" as const,
        message: "Provider error: upstream timeout",
      }),
      sendConnectionRequest: async () => ({
        ok: false as const,
        state: "error" as const,
        code: "provider_error" as const,
        message: "Provider error: upstream timeout",
      }),
      likePost: (i) => linkedin.likePost(i),
      viewProfile: (i) => linkedin.viewProfile(i),
      endorseSkills: (i) => linkedin.endorseSkills(i),
      getAccountHealth: (a) => linkedin.getAccountHealth(a),
    };
    const summary = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: refusing, now: NOW },
      { workspaceId: WS }
    );
    expect(summary.errors).toBe(1);
    expect(summary.blockedLinkedIn).toBe(0);
    expect(store.claims.size).toBe(0);
    expect(store.enrollments[0].current_step).toBe(0);
    expect(store.enrollments[0].last_step_at).toBeNull();
  });
});
