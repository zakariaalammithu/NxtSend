/**
 * Fix-Flows wave — jobs tests for WF-03 (atomic claim, stale reaper,
 * timeout) and WF-13 (follow_up_due scans ALL due enrollments and
 * reports failed — never completed — on a partial scan).
 */

import { describe, it, expect } from "vitest";
import { runDueJobs } from "../runner";
import { createJobHandlers } from "../handlers";
import { InMemoryJobStore } from "../store";
import type { JobsContext } from "../types";
import type {
  ExecutorStore,
  ExecutorEnrollment,
  ExecutorCampaign,
  StepExecutionRecord,
} from "@/lib/executor/types";
import type { InboxMessage } from "@/lib/data/inbox";
import type { CampaignStep } from "@/types";
import type { Lead } from "@/types";

const NOW = new Date("2026-12-03T12:00:00.000Z");

function baseContext(): JobsContext {
  return {
    async listWorkspaces() {
      return [];
    },
    async getWorkspacePlan() {
      return "free";
    },
    async countWorkspaceMetric() {
      return 0;
    },
    async upsertUsageRecord() {},
    async listDueWebhookRetries() {
      return [];
    },
    async retryWebhookDelivery() {
      return { status: "no_config" };
    },
  };
}

// ── WF-03: atomic claim ─────────────────────────────────────────────────────

describe("WF-03 atomic job claiming", () => {
  it("two concurrent workers each process a job at most once", async () => {
    const store = new InMemoryJobStore();
    for (let i = 0; i < 5; i++) {
      store.seed({ type: "usage_rollup", idempotency_key: `rollup:${i}` });
    }
    const ctx = baseContext();
    const handlers = createJobHandlers();
    const [a, b] = await Promise.all([
      runDueJobs({ store, ctx, handlers }),
      runDueJobs({ store, ctx, handlers }),
    ]);
    // 5 jobs exist; each was EXECUTED exactly once across both runs.
    // `processed` also counts the loser's already-claimed skips (5),
    // so it totals 10 — the executed count is what must be 5.
    expect(a.completed + b.completed).toBe(5);
    expect(a.processed + b.processed).toBe(10);
    expect(a.skipped + b.skipped).toBe(5);
    // No job was claimed twice: every run row belongs to a distinct job.
    const runJobIds = store.runs.map((r) => r.job_id);
    expect(new Set(runJobIds).size).toBe(5);
  });

  it("claimJob is conditional: a second claim of a running job returns null", async () => {
    const store = new InMemoryJobStore();
    const job = store.seed({ type: "usage_rollup", idempotency_key: "rollup:once" });
    const first = await store.claimJob(job.id);
    expect(first).not.toBeNull();
    expect(first!.status).toBe("running");
    expect(first!.attempts).toBe(1);
    expect(await store.claimJob(job.id)).toBeNull();
  });

  it("the staleness reaper fails running jobs older than the window", async () => {
    const store = new InMemoryJobStore();
    // Times are relative to the real clock: a fixed "now" in the
    // future would make every job look stale.
    const now = new Date();
    const stale = store.seed({
      type: "usage_rollup",
      idempotency_key: "rollup:stale",
      status: "running",
    });
    // Pretend the worker crashed 30 minutes ago.
    store.jobs.get(stale.id)!.updated_at = new Date(
      now.getTime() - 30 * 60_000
    ).toISOString();
    const fresh = store.seed({
      type: "usage_rollup",
      idempotency_key: "rollup:fresh",
      status: "running",
    });
    const reaped = await store.reapStaleRunningJobs(
      now.toISOString(),
      new Date(now.getTime() - 10 * 60_000).toISOString()
    );
    expect(reaped).toBe(1);
    expect(store.jobs.get(stale.id)!.status).toBe("failed");
    expect(store.jobs.get(fresh.id)!.status).toBe("running");
  });

  it("runDueJobs reaps a stale job before processing due jobs", async () => {
    const store = new InMemoryJobStore();
    const now = new Date();
    const stale = store.seed({
      type: "usage_rollup",
      idempotency_key: "rollup:stale-run",
      status: "running",
    });
    store.jobs.get(stale.id)!.updated_at = new Date(
      now.getTime() - 30 * 60_000
    ).toISOString();
    store.seed({ type: "usage_rollup", idempotency_key: "rollup:due" });
    const summary = await runDueJobs({
      store,
      ctx: baseContext(),
      handlers: createJobHandlers(),
      now,
    });
    expect(summary.reapedStale).toBe(1);
    expect(summary.processed).toBe(1);
  });
});

// ── WF-13: scan pagination ──────────────────────────────────────────────────

/** Minimal executor store: N due email enrollments, one campaign, one step. */
class ScanFakeStore implements ExecutorStore {
  readonly simulated = true;
  enrollments: ExecutorEnrollment[];
  /** Enrollments whose send throws (to force a partial scan). */
  failingLeadIds = new Set<string>();
  sentLeadIds: string[] = [];
  claims = new Map<string, { id: string }>();
  private seq = 0;

  constructor(count: number) {
    this.enrollments = Array.from({ length: count }, (_, i) => ({
      id: `enr_${i}`,
      workspace_id: "ws_1",
      campaign_id: "cmp_1",
      lead_id: `lead_${i}`,
      status: "pending",
      current_step: 0,
      enrolled_at: "2026-01-01T00:00:00.000Z",
      last_step_at: null,
    }));
  }

  async listEnrollments(
    workspaceId: string | null,
    limit?: number,
    offset = 0
  ) {
    const all = this.enrollments.filter(
      (e) => !workspaceId || e.workspace_id === workspaceId
    );
    // WF-13: honor the offset — the executor pages through ALL
    // enrollments, and a store that ignores `offset` would return the
    // first page forever.
    return limit === undefined
      ? all.slice(offset)
      : all.slice(offset, offset + limit);
  }

  async getCampaign(): Promise<ExecutorCampaign | null> {
    return {
      id: "cmp_1",
      workspace_id: "ws_1",
      name: "Scan campaign",
      type: "email",
      status: "active",
      email_account_id: "acct_1",
    } as ExecutorCampaign;
  }

  async getSteps(): Promise<CampaignStep[]> {
    return [
      {
        id: "step_1",
        campaign_id: "cmp_1",
        step_order: 1,
        step_type: "email",
        delay_hours: 0,
        subject: "Hi",
        content: "Hello {{first_name}}",
        config: {},
      },
    ];
  }

  async getLead(_ws: string, leadId: string): Promise<Lead | null> {
    return {
      id: leadId,
      workspace_id: "ws_1",
      first_name: "Pat",
      last_name: "Doe",
      email: `${leadId}@example.com`,
      status: "new",
      tags: [],
      custom_fields: {},
      created_at: "2026-01-01T00:00:00.000Z",
    };
  }

  async getLeadSignals() {
    return { repliedAt: null, suppressionReason: null };
  }

  async getWorkspacePlan() {
    return "growth" as const;
  }

  async countEmailsThisMonth() {
    return 0;
  }

  async updateEnrollment() {}

  async claimStepExecution(
    input: Parameters<ExecutorStore["claimStepExecution"]>[0]
  ): Promise<StepExecutionRecord | null> {
    if (this.claims.has(input.idempotency_key)) return null;
    const record = { id: `exec_${++this.seq}` };
    this.claims.set(input.idempotency_key, record);
    // Claiming completes the enrollment for the next page: the
    // paginated scan must reach enrollments past the first 200.
    this.enrollments = this.enrollments.filter(
      (e) => e.id !== input.enrollment_id
    );
    return {
      id: record.id,
      workspace_id: input.workspace_id,
      campaign_id: input.campaign_id,
      enrollment_id: input.enrollment_id,
      lead_id: input.lead_id,
      step_order: input.step_order,
      step_type: input.step_type as never,
      channel: input.channel as never,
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
  }

  async completeStepExecution() {}
  async releaseStepExecution() {}
  async appendActivity() {}
  async insertMessage(): Promise<InboxMessage> {
    return { id: "msg_1" } as unknown as InboxMessage;
  }
  async ensureConversation() {
    return "conv_1";
  }
}

function scanContext(store: ScanFakeStore, failLeads: string[] = []): JobsContext {
  store.failingLeadIds = new Set(failLeads);
  return {
    ...baseContext(),
    getSequenceExecutor: () => ({
      store,
      adapter: {
        provider: "test",
        getState: () => "connected" as const,
        sendEmail: async (input: { to: string }) => {
          const leadId = input.to.split("@")[0];
          if (store.failingLeadIds.has(leadId)) {
            return {
              status: "error" as const,
              provider: "test",
              providerMessageId: null,
              message: "provider exploded",
            };
          }
          store.sentLeadIds.push(leadId);
          return {
            status: "sent" as const,
            provider: "test",
            providerMessageId: "pm_1",
            message: "sent",
          };
        },
      },
    }),
  };
}

describe("WF-13 follow_up_due scan pagination", () => {
  it("scans past the 200 cap: 250 due enrollments all get decided", async () => {
    const store = new ScanFakeStore(250);
    const jobStore = new InMemoryJobStore();
    jobStore.seed({ type: "follow_up_due", idempotency_key: "scan:250" });
    const summary = await runDueJobs({
      store: jobStore,
      ctx: scanContext(store),
      handlers: createJobHandlers(),
    });
    expect(summary.processed).toBe(1);
    expect(summary.completed).toBe(1);
    expect(store.sentLeadIds).toHaveLength(250);
    expect(summary.results[0].message).toMatch(/250 enrollment\(s\) scanned/);
  });

  it("a scan with errors reports failed (not completed) so it retries", async () => {
    const store = new ScanFakeStore(3);
    const jobStore = new InMemoryJobStore();
    jobStore.seed({ type: "follow_up_due", idempotency_key: "scan:errors" });
    const summary = await runDueJobs({
      store: jobStore,
      ctx: scanContext(store, ["lead_1"]),
      handlers: createJobHandlers(),
    });
    expect(summary.processed).toBe(1);
    expect(summary.completed).toBe(0);
    expect(summary.failed).toBe(1);
    expect(summary.results[0].message).toMatch(/PARTIAL/);
    // The two healthy enrollments still sent.
    expect(store.sentLeadIds).toHaveLength(2);
  });
});
