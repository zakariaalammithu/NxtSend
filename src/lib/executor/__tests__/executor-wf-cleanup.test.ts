/**
 * Executor cleanup-wave tests (WF-07 / WF-13 / WF-14 / WF-17).
 *
 * Fake store + fake email adapter, no I/O. The fake store honors
 * offset pagination (WF-13) and scope-aware reply signals (WF-14)
 * exactly like the real stores, so these tests pin the core's
 * behaviour rather than the fakes'.
 */
import { describe, it, expect } from "vitest";
import { executeDueSteps, MAX_RENDERED_MESSAGE_CHARS } from "../core";
import type {
  ExecutorCampaign,
  ExecutorEnrollment,
  ExecutorStore,
  LeadSignalScope,
  LeadSignals,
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

const WS = "ws_1";
const NOW = new Date("2026-10-19T10:00:00.000Z");
const HOUR = 3600_000;
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * HOUR).toISOString();
const hoursAhead = (h: number) => new Date(NOW.getTime() + h * HOUR).toISOString();

function makeLead(partial: Partial<Lead> = {}): Lead {
  return {
    id: "lead_1",
    workspace_id: WS,
    first_name: "Sarah",
    last_name: "Chen",
    email: "sarah@acme.test",
    company: "Acme",
    job_title: "VP Sales",
    status: "new",
    tags: [],
    custom_fields: {},
    created_at: hoursAgo(100),
    ...partial,
  };
}

function makeCampaign(partial: Partial<ExecutorCampaign> = {}): ExecutorCampaign {
  return {
    id: "camp_1",
    workspace_id: WS,
    name: "Test campaign",
    type: "email",
    status: "active",
    sender_account_id: "acc_li",
    email_account_id: "acc_em",
    ...partial,
  };
}

function makeEnrollment(partial: Partial<ExecutorEnrollment> = {}): ExecutorEnrollment {
  return {
    id: "enr_1",
    workspace_id: WS,
    campaign_id: "camp_1",
    lead_id: "lead_1",
    status: "active",
    current_step: 0,
    enrolled_at: hoursAgo(2),
    last_step_at: null,
    ...partial,
  };
}

function makeStep(partial: Partial<CampaignStep> = {}): CampaignStep {
  return {
    id: "step_1",
    campaign_id: "camp_1",
    step_order: 0,
    step_type: "email",
    delay_hours: 0,
    subject: "Intro",
    content: "Hi {{first_name}}.",
    config: {},
    ...partial,
  };
}

class FakeStore implements ExecutorStore {
  readonly simulated = false;
  enrollments: ExecutorEnrollment[] = [];
  campaigns = new Map<string, ExecutorCampaign>();
  stepsByCampaign = new Map<string, CampaignStep[]>();
  leads = new Map<string, Lead>();
  /** Replies keyed by campaign id — the scope-aware signal source. */
  repliesByCampaign = new Map<string, string>();
  capturedScopes: Array<LeadSignalScope | undefined> = [];
  claims = new Map<string, StepExecutionRecord>();
  messages: InsertMessageInput[] = [];
  activities: Array<{ campaign_id: string | null; action: string; details: string }> = [];
  plan: PlanType = "growth";
  private seq = 0;

  async listEnrollments(
    workspaceId: string | null,
    limit: number,
    offset = 0
  ): Promise<ExecutorEnrollment[]> {
    const all = this.enrollments.filter(
      (e) => !workspaceId || e.workspace_id === workspaceId
    );
    return all.slice(offset, offset + limit);
  }
  async getCampaign(workspaceId: string, campaignId: string) {
    const c = this.campaigns.get(campaignId);
    return c && c.workspace_id === workspaceId ? c : null;
  }
  async getSteps(campaignId: string) {
    return this.stepsByCampaign.get(campaignId) ?? [];
  }
  async getLead(_ws: string, leadId: string) {
    return this.leads.get(leadId) ?? null;
  }
  async getLeadSignals(
    _ws: string,
    lead: Lead,
    _enrolledAt: string,
    scope?: LeadSignalScope
  ): Promise<LeadSignals> {
    this.capturedScopes.push(scope);
    void lead;
    return {
      repliedAt: scope?.campaignId
        ? (this.repliesByCampaign.get(scope.campaignId) ?? null)
        : null,
      suppressionReason: null,
    };
  }
  async getWorkspacePlan() {
    return this.plan;
  }
  async countEmailsThisMonth() {
    return 0;
  }
  async claimStepExecution(
    input: Parameters<ExecutorStore["claimStepExecution"]>[0]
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
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    };
    this.claims.set(input.idempotency_key, record);
    return record;
  }
  async completeStepExecution(
    id: string,
    patch: Partial<
      Pick<
        StepExecutionRecord,
        "status" | "detail" | "message_id" | "provider" | "provider_message_id"
      >
    >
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
  async insertMessage(input: InsertMessageInput): Promise<InboxMessage> {
    this.messages.push(input);
    return {
      id: `msg_row_${this.messages.length}`,
      conversation_id: input.conversation_id,
    } as unknown as InboxMessage;
  }
  async updateEnrollment(
    enrollmentId: string,
    patch: { status?: string; current_step?: number; last_step_at?: string | null }
  ) {
    const e = this.enrollments.find((x) => x.id === enrollmentId);
    if (!e) throw new Error(`enrollment ${enrollmentId} not found`);
    if (patch.status !== undefined) e.status = patch.status;
    if (patch.current_step !== undefined) e.current_step = patch.current_step;
    if (patch.last_step_at !== undefined) e.last_step_at = patch.last_step_at;
  }
  async appendActivity(
    _ws: string,
    entry: { campaign_id: string | null; action: string; details: string }
  ) {
    this.activities.push(entry);
  }
}

class FakeAdapter implements EmailProviderAdapter {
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
      message: "accepted",
    };
  }
}

function setup() {
  const store = new FakeStore();
  const adapter = new FakeAdapter();
  store.campaigns.set("camp_1", makeCampaign());
  store.stepsByCampaign.set("camp_1", [makeStep()]);
  store.leads.set("lead_1", makeLead());
  store.enrollments.push(makeEnrollment());
  return { store, adapter };
}

describe("WF-07 rendered-length check", () => {
  it("defers + flags a rendered body over the cap instead of sending truncated", async () => {
    const { store, adapter } = setup();
    store.leads.set(
      "lead_1",
      makeLead({ custom_fields: { big: "x".repeat(MAX_RENDERED_MESSAGE_CHARS + 1) } })
    );
    store.stepsByCampaign.set("camp_1", [
      makeStep({ content: "{{big}}" }),
    ]);
    const summary = await executeDueSteps(
      { store, adapter, now: NOW },
      { workspaceId: WS }
    );
    expect(adapter.calls).toHaveLength(0);
    expect(store.messages).toHaveLength(0);
    expect(summary.overlongDeferred).toBe(1);
    expect(summary.sent).toBe(0);
    // The claim was released: the step stays due and a later scan
    // can retry it once the step is edited shorter.
    expect(store.claims.size).toBe(0);
    expect(
      store.activities.some((a) => a.action === "step_deferred_overlong")
    ).toBe(true);
    expect(summary.log.join("\n")).toContain("overlong");
  });

  it("sends a rendered body exactly at the cap", async () => {
    const { store, adapter } = setup();
    store.leads.set(
      "lead_1",
      makeLead({ custom_fields: { big: "x".repeat(MAX_RENDERED_MESSAGE_CHARS) } })
    );
    store.stepsByCampaign.set("camp_1", [
      makeStep({ content: "{{big}}" }),
    ]);
    const summary = await executeDueSteps(
      { store, adapter, now: NOW },
      { workspaceId: WS }
    );
    expect(summary.overlongDeferred).toBe(0);
    expect(summary.sent).toBe(1);
    expect(adapter.calls).toHaveLength(1);
  });
});

describe("WF-13 offset pagination", () => {
  it("pages through all enrollments instead of starving past the first page", async () => {
    const { store, adapter } = setup();
    store.enrollments = [];
    for (let i = 0; i < 5; i++) {
      store.leads.set(`lead_${i + 1}`, makeLead({ id: `lead_${i + 1}` }));
      store.enrollments.push(
        makeEnrollment({ id: `enr_${i + 1}`, lead_id: `lead_${i + 1}` })
      );
    }
    const summary = await executeDueSteps(
      { store, adapter, now: NOW, limit: 2 },
      { workspaceId: WS }
    );
    expect(summary.scanned).toBe(5);
    expect(summary.sent).toBe(5);
    expect(adapter.calls).toHaveLength(5);
  });
});

describe("WF-14 reply-signal scope", () => {
  it("passes the enrollment's campaign + channel to getLeadSignals", async () => {
    const { store, adapter } = setup();
    await executeDueSteps({ store, adapter, now: NOW }, { workspaceId: WS });
    expect(store.capturedScopes).toHaveLength(1);
    expect(store.capturedScopes[0]).toEqual({
      campaignId: "camp_1",
      channel: "email",
    });
  });

  it("a reply to ANOTHER campaign does not stop this enrollment", async () => {
    const { store, adapter } = setup();
    store.repliesByCampaign.set("camp_2", hoursAgo(1));
    const summary = await executeDueSteps(
      { store, adapter, now: NOW },
      { workspaceId: WS }
    );
    expect(summary.stoppedReply).toBe(0);
    expect(summary.sent).toBe(1);
  });

  it("a reply to THIS campaign stops the enrollment", async () => {
    const { store, adapter } = setup();
    store.repliesByCampaign.set("camp_1", hoursAgo(1));
    const summary = await executeDueSteps(
      { store, adapter, now: NOW },
      { workspaceId: WS }
    );
    expect(summary.stoppedReply).toBe(1);
    expect(summary.sent).toBe(0);
    expect(adapter.calls).toHaveLength(0);
  });
});

describe("WF-17 scheduled campaigns", () => {
  it("skips an active campaign whose scheduled_start_at is in the future", async () => {
    const { store, adapter } = setup();
    store.campaigns.set(
      "camp_1",
      makeCampaign({ scheduled_start_at: hoursAhead(2) })
    );
    const summary = await executeDueSteps(
      { store, adapter, now: NOW },
      { workspaceId: WS }
    );
    expect(summary.skippedScheduled).toBe(1);
    expect(summary.sent).toBe(0);
    expect(adapter.calls).toHaveLength(0);
    expect(store.claims.size).toBe(0);
  });

  it("runs an active campaign whose scheduled_start_at has passed", async () => {
    const { store, adapter } = setup();
    store.campaigns.set(
      "camp_1",
      makeCampaign({ scheduled_start_at: hoursAgo(1) })
    );
    const summary = await executeDueSteps(
      { store, adapter, now: NOW },
      { workspaceId: WS }
    );
    expect(summary.skippedScheduled).toBe(0);
    expect(summary.sent).toBe(1);
  });

  it("skips a campaign with status 'scheduled'", async () => {
    const { store, adapter } = setup();
    store.campaigns.set(
      "camp_1",
      makeCampaign({ status: "scheduled", scheduled_start_at: hoursAhead(2) })
    );
    const summary = await executeDueSteps(
      { store, adapter, now: NOW },
      { workspaceId: WS }
    );
    expect(summary.sent).toBe(0);
    expect(adapter.calls).toHaveLength(0);
  });
});
