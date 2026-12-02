/**
 * WF-02 / API-04 / PERF-01 tests for the sequence executor.
 *
 * WF-02: the working-hours/weekday gate applies to EMAIL steps too
 * (defer, never drop).
 * API-04: safety/warm-up read ERRORS fail closed (defer with
 * `safety_check_failed`, no claim, no skip, error logged) — while a
 * MISSING safety row still reads as the built-in defaults.
 * PERF-01: campaigns + leads are batch-fetched for the enrollment
 * set (one query per set); per-enrollment claiming stays atomic.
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
import type { CampaignStep, Lead, PlanType } from "@/types";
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
  defaultSafetySettings,
  type SafetySettings,
} from "@/lib/data/safety-settings";
import {
  startTransition,
  type AccountWarmupState,
} from "@/lib/linkedin/warmup";
import { DEFAULT_WARMUP_LIMITS } from "@/lib/data/audience-source";

const WS = "ws_1";
const MONDAY_10 = new Date("2026-10-19T10:00:00.000Z");
const MONDAY_02 = new Date("2026-10-19T02:00:00.000Z");
const SATURDAY_10 = new Date("2026-10-17T10:00:00.000Z");
const hoursAgo = (h: number) =>
  new Date(MONDAY_10.getTime() - h * 3_600_000).toISOString();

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
    step_type: "email",
    delay_hours: 0,
    subject: "Hi {{first_name}}",
    content: "Hello {{first_name}}",
    config: {},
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

class FakeLinkedInAdapter implements LinkedInProviderAdapter {
  readonly provider = "fake-linkedin";
  readonly providerLabel = "Fake LinkedIn (test)";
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
  async sendMessage(): Promise<LinkedInActionResult> {
    return {
      ok: true,
      providerMessageId: "li_msg_1",
      message: "LinkedIn action accepted by provider (message ID li_msg_1).",
    };
  }
  async sendConnectionRequest(): Promise<LinkedInActionResult> {
    return {
      ok: true,
      providerMessageId: "li_msg_1",
      message: "LinkedIn action accepted by provider (message ID li_msg_1).",
    };
  }
  async likePost(_i: LinkedInEngagementInput): Promise<LinkedInActionResult> {
    return {
      ok: false,
      state: "configuration_required",
      code: "provider_not_configured",
      message: "No provider implementation yet.",
    };
  }
  async viewProfile(_i: LinkedInEngagementInput): Promise<LinkedInActionResult> {
    return {
      ok: false,
      state: "configuration_required",
      code: "provider_not_configured",
      message: "No provider implementation yet.",
    };
  }
  async endorseSkills(_i: LinkedInEngagementInput): Promise<LinkedInActionResult> {
    return {
      ok: false,
      state: "configuration_required",
      code: "provider_not_configured",
      message: "No provider implementation yet.",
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
  activities: Array<{ campaign_id: string | null; action: string; details: string }> = [];
  safetySettings: SafetySettings | null = defaultSafetySettings(WS);
  warmupState: AccountWarmupState | null = null;
  throwSafety = false;
  throwCountConnections = false;
  throwCountActions = false;
  getCampaignCalls = 0;
  getLeadCalls = 0;
  getCampaignsByIdsCalls = 0;
  getLeadsByIdsCalls = 0;
  private seq = 0;

  async listEnrollments() {
    return this.enrollments;
  }
  async getCampaign(_ws: string, campaignId: string) {
    this.getCampaignCalls++;
    return this.campaigns.get(campaignId) ?? null;
  }
  async getCampaignsByIds(_ws: string, campaignIds: string[]) {
    this.getCampaignsByIdsCalls++;
    const out = new Map<string, ExecutorCampaign>();
    for (const id of campaignIds) {
      const c = this.campaigns.get(id);
      if (c) out.set(id, c);
    }
    return out;
  }
  async getSteps(campaignId: string) {
    return this.stepsByCampaign.get(campaignId) ?? [];
  }
  async getLead(_ws: string, leadId: string) {
    this.getLeadCalls++;
    return this.leads.get(leadId) ?? null;
  }
  async getLeadsByIds(_ws: string, leadIds: string[]) {
    this.getLeadsByIdsCalls++;
    const out = new Map<string, Lead>();
    for (const id of leadIds) {
      const l = this.leads.get(id);
      if (l) out.set(id, l);
    }
    return out;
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
      created_at: MONDAY_10.toISOString(),
      updated_at: MONDAY_10.toISOString(),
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
  async getSafetySettings(_ws: string): Promise<SafetySettings | null> {
    if (this.throwSafety) throw new Error("DB read failed: safety_settings");
    return this.safetySettings;
  }
  async countLinkedInConnectionsToday(): Promise<number> {
    if (this.throwCountConnections) {
      throw new Error("DB read failed: connection count");
    }
    return 0;
  }
  async getAccountWarmupState() {
    return this.warmupState;
  }
  async countLinkedInActionsToday() {
    if (this.throwCountActions) {
      throw new Error("DB read failed: warm-up usage");
    }
    return {
      connection_requests: 0,
      messages: 0,
      profile_views: 0,
      like_post: 0,
      endorse_skills: 0,
      find_email: 0,
    };
  }
  async countLinkedInSentTotal() {
    return 0;
  }
}

function setupEmail(opts: { enrollmentCount?: number; step?: CampaignStep } = {}) {
  const store = new FakeStore();
  const campaign: ExecutorCampaign = {
    id: "camp_1",
    workspace_id: WS,
    name: "Email campaign",
    type: "email",
    status: "active",
    sender_account_id: "acc_li",
    email_account_id: "acc_em",
  };
  store.campaigns.set(campaign.id, campaign);
  store.stepsByCampaign.set("camp_1", [opts.step ?? makeStep()]);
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
      // Enrolled Friday, so the (delay 0) step is due at every run
      // time these tests use (Sat 10:00, Mon 02:00, Mon 10:00).
      enrolled_at: "2026-10-16T00:00:00.000Z",
      last_step_at: null,
    });
  }
  return { store, email: new FakeEmailAdapter(), linkedin: new FakeLinkedInAdapter() };
}

const runEmail = (store: FakeStore, email: FakeEmailAdapter, now: Date) =>
  executeDueSteps({ store, adapter: email, now }, { workspaceId: WS });

describe("WF-02 — working-hours gate applies to email steps", () => {
  it("defers a due email step at 02:00 UTC (outside 09:00–18:00) — no claim, stays due", async () => {
    const { store, email } = setupEmail();
    const summary = await runEmail(store, email, MONDAY_02);
    expect(summary.safetyDeferred).toBe(1);
    expect(summary.sent).toBe(0);
    expect(email.calls).toHaveLength(0);
    expect(store.claims.size).toBe(0);
    expect(store.enrollments[0].current_step).toBe(0);
    expect(store.enrollments[0].status).toBe("active");
    const deferral = store.activities.find(
      (a) => a.action === "step_deferred_safety"
    );
    expect(deferral?.details).toContain("outside the workspace working hours");
    expect(deferral?.details).toContain("due email send(s)");
  });

  it("defers on a non-working day (Saturday 10:00) and sends in-window (Monday 10:00)", async () => {
    const saturday = setupEmail();
    const satSummary = await runEmail(saturday.store, saturday.email, SATURDAY_10);
    expect(satSummary.safetyDeferred).toBe(1);
    expect(satSummary.sent).toBe(0);

    const monday = setupEmail();
    const monSummary = await runEmail(monday.store, monday.email, MONDAY_10);
    expect(monSummary.safetyDeferred).toBe(0);
    expect(monSummary.sent).toBe(1);
  });

  it("a store without the safety surface leaves email behaviour untouched (and flags the inert gate)", async () => {
    const { store, email } = setupEmail();
    (store as unknown as Record<string, unknown>).getSafetySettings = undefined;
    (store as unknown as Record<string, unknown>).countLinkedInConnectionsToday =
      undefined;
    const summary = await runEmail(store, email, MONDAY_02);
    expect(summary.sent).toBe(1);
    expect(summary.safetyDeferred).toBe(0);
    expect(summary.safetyGateInert).toBe(true);
    expect(summary.log.some((l) => l.includes("safety gate was inert"))).toBe(true);
  });
});

describe("API-04 — safety reads fail closed", () => {
  it("a throwing getSafetySettings defers the LinkedIn step: no claim, no skip, error logged", async () => {
    const { store, email, linkedin } = setupEmail({
      step: makeStep({ step_type: "connection_request", subject: "", content: "Hi" }),
    });
    store.throwSafety = true;
    const summary = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: linkedin, now: MONDAY_10 },
      { workspaceId: WS }
    );
    expect(summary.safetyCheckFailed).toBe(1);
    expect(summary.sent).toBe(0);
    expect(summary.skippedLinkedIn).toBe(0);
    expect(store.claims.size).toBe(0);
    expect(store.enrollments[0].current_step).toBe(0);
    expect(
      store.activities.some((a) => a.action === "step_deferred_safety_check")
    ).toBe(true);
    expect(summary.log.some((l) => l.includes("safety check failed"))).toBe(true);
  });

  it("a throwing connection-count read fails closed too", async () => {
    const { store, email, linkedin } = setupEmail({
      step: makeStep({ step_type: "connection_request", subject: "", content: "Hi" }),
    });
    store.throwCountConnections = true;
    const summary = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: linkedin, now: MONDAY_10 },
      { workspaceId: WS }
    );
    expect(summary.safetyCheckFailed).toBe(1);
    expect(store.claims.size).toBe(0);
  });

  it("a throwing warm-up usage read fails closed too", async () => {
    const { store, email, linkedin } = setupEmail({
      step: makeStep({ step_type: "connection_request", subject: "", content: "Hi" }),
    });
    // Warming Day 1 so the gate actually reads today's usage.
    const t = startTransition("conservative", MONDAY_10, null);
    store.warmupState = {
      accountId: "acc_li",
      displayName: "Alex Vance",
      enabled: true,
      status: "warming",
      preset: "conservative",
      schedule: t.patch.schedule ?? null,
      overrides: null,
      startedAt: MONDAY_10.toISOString(),
      pausedAt: null,
      pausedMs: 0,
      graduatedAt: null,
      dailyLimits: { ...DEFAULT_WARMUP_LIMITS },
      history: [t.entry],
    };
    store.throwCountActions = true;
    const summary = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: linkedin, now: MONDAY_10 },
      { workspaceId: WS }
    );
    expect(summary.safetyCheckFailed).toBe(1);
    expect(store.claims.size).toBe(0);
  });

  it("a throwing safety read defers an EMAIL step too (WF-02 + API-04)", async () => {
    const { store, email } = setupEmail();
    store.throwSafety = true;
    const summary = await runEmail(store, email, MONDAY_10);
    expect(summary.safetyCheckFailed).toBe(1);
    expect(summary.sent).toBe(0);
    expect(email.calls).toHaveLength(0);
    expect(store.claims.size).toBe(0);
  });

  it("a MISSING safety row is not an error: defaults apply and the step dispatches", async () => {
    const { store, email, linkedin } = setupEmail({
      step: makeStep({ step_type: "connection_request", subject: "", content: "Hi" }),
    });
    store.safetySettings = null;
    const summary = await executeDueSteps(
      { store, adapter: email, linkedinAdapter: linkedin, now: MONDAY_10 },
      { workspaceId: WS }
    );
    expect(summary.safetyCheckFailed).toBe(0);
    expect(summary.sent).toBe(1);
  });
});

describe("PERF-01 — batch-fetch campaigns and leads", () => {
  it("200 enrollments: one batch campaign query + one batch lead query, identical outcomes", async () => {
    const { store, email } = setupEmail({ enrollmentCount: 200 });
    const summary = await runEmail(store, email, MONDAY_10);
    expect(summary.sent).toBe(200);
    expect(summary.scanned).toBe(200);
    expect(store.getCampaignsByIdsCalls).toBe(1);
    expect(store.getLeadsByIdsCalls).toBe(1);
    expect(store.getCampaignCalls).toBe(0);
    expect(store.getLeadCalls).toBe(0);
    expect(email.calls).toHaveLength(200);
  });

  it("without batch methods the per-enrollment reads still produce identical outcomes", async () => {
    const { store, email } = setupEmail({ enrollmentCount: 200 });
    (store as unknown as Record<string, unknown>).getCampaignsByIds = undefined;
    (store as unknown as Record<string, unknown>).getLeadsByIds = undefined;
    const summary = await runEmail(store, email, MONDAY_10);
    expect(summary.sent).toBe(200);
    expect(store.getCampaignCalls).toBe(200);
    expect(store.getLeadCalls).toBe(200);
  });

  it("per-enrollment claiming stays atomic under batching", async () => {
    const { store, email } = setupEmail({ enrollmentCount: 3 });
    // Pre-claim enrollment 1's step (a prior run's claim).
    await store.claimStepExecution({
      workspace_id: WS,
      campaign_id: "camp_1",
      enrollment_id: "enr_1",
      lead_id: "lead_1",
      step_order: 0,
      step_type: "email",
      channel: "email",
      account_id: "acc_em",
      idempotency_key: "step:enr_1:0",
      simulated: false,
    });
    const summary = await runEmail(store, email, MONDAY_10);
    expect(summary.sent).toBe(2);
    expect(summary.alreadyClaimed).toBe(1);
    expect(store.getCampaignsByIdsCalls).toBe(1);
  });
});
