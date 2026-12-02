/**
 * WF-17 — campaign activation job tests.
 *
 * The handler is tested directly against a fake JobsContext (no DB,
 * no network) plus one runner-level test proving the job type is
 * registered and drains through runDueJobs.
 */
import { describe, it, expect } from "vitest";
import { createJobHandlers } from "../handlers";
import { runDueJobs } from "../runner";
import { InMemoryJobStore } from "../store";
import type { JobRecord, JobsContext } from "../types";

function baseContext(
  overrides: Partial<JobsContext> = {}
): JobsContext {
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
    ...overrides,
  };
}

function activationJob(): JobRecord {
  return {
    id: "job_act_1",
    workspace_id: null,
    type: "campaign_activation",
    payload: { source: "daily_cron" },
    idempotency_key: "campaign-activation:2026-12-03",
    status: "pending",
    attempts: 0,
    max_attempts: 3,
    run_after: new Date("2026-12-03T09:00:00.000Z").toISOString(),
    last_error: null,
    created_at: new Date("2026-12-03T09:00:00.000Z").toISOString(),
    updated_at: new Date("2026-12-03T09:00:00.000Z").toISOString(),
    completed_at: null,
  };
}

describe("WF-17 campaign_activation handler", () => {
  it("reports activated campaigns and completes", async () => {
    const ctx = baseContext({
      async activateDueScheduledCampaigns() {
        return { activated: ["camp_1", "camp_2"], held: [] };
      },
    });
    const outcome = await createJobHandlers().campaign_activation!(
      activationJob(),
      ctx
    );
    expect(outcome.status).toBe("completed");
    expect(outcome.message).toContain("2 activated");
    expect(outcome.message).toContain("camp_1");
  });

  it("completes (not failed) when a campaign is held by the launch guard", async () => {
    const ctx = baseContext({
      async activateDueScheduledCampaigns() {
        return {
          activated: ["camp_1"],
          held: [
            {
              id: "camp_2",
              reason:
                "linkedin_provider_required: this campaign has LinkedIn steps but no LinkedIn provider is connected.",
            },
          ],
        };
      },
    });
    const outcome = await createJobHandlers().campaign_activation!(
      activationJob(),
      ctx
    );
    expect(outcome.status).toBe("completed");
    expect(outcome.message).toContain("1 activated");
    expect(outcome.message).toContain("1 held scheduled");
    expect(outcome.message).toContain("camp_2");
  });

  it("skips honestly when the context cannot activate campaigns", async () => {
    const ctx = baseContext();
    const outcome = await createJobHandlers().campaign_activation!(
      activationJob(),
      ctx
    );
    expect(outcome.status).toBe("skipped");
    expect(outcome.message).toMatch(/not available/i);
  });

  it("drains through the runner with the registered handler", async () => {
    const store = new InMemoryJobStore();
    store.seed({
      type: "campaign_activation",
      idempotency_key: "campaign-activation:2026-12-03",
    });
    const ctx = baseContext({
      async activateDueScheduledCampaigns() {
        return { activated: ["camp_9"], held: [] };
      },
    });
    const summary = await runDueJobs({
      store,
      ctx,
      handlers: createJobHandlers(),
    });
    expect(summary.processed).toBe(1);
    expect(summary.completed).toBe(1);
    expect(summary.failed).toBe(0);
  });
});
