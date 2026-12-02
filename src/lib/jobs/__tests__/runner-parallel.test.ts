/**
 * PERF-04 — bounded-pool parallel job execution.
 *
 * Claimed jobs run concurrently up to `concurrency`; the default (1)
 * stays sequential. The probe below measures the maximum number of
 * handlers in flight, which is deterministic enough at a 30 ms
 * dwell: with a pool of 4 all four overlap, with a pool of 1 they
 * never do. Results stay in due-list order either way.
 */
import { describe, it, expect } from "vitest";
import { runDueJobs } from "../runner";
import { InMemoryJobStore } from "../store";
import type { JobHandler, JobsContext } from "../types";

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

describe("PERF-04 bounded-pool execution", () => {
  it("runs claimed jobs concurrently up to the pool size", async () => {
    const store = new InMemoryJobStore();
    for (let i = 0; i < 4; i++) {
      store.seed({ type: "slow_job", idempotency_key: `slow:${i}` });
    }
    let inFlight = 0;
    let maxInFlight = 0;
    const slowHandler: JobHandler = async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 30));
      inFlight--;
      return { status: "completed", message: "done" };
    };
    const summary = await runDueJobs({
      store,
      ctx: baseContext(),
      handlers: { slow_job: slowHandler },
      concurrency: 4,
    });
    expect(summary.processed).toBe(4);
    expect(summary.completed).toBe(4);
    expect(maxInFlight).toBe(4);
    expect(summary.results.map((r) => r.jobId)).toHaveLength(4);
  });

  it("stays sequential at concurrency 1 (the default)", async () => {
    const store = new InMemoryJobStore();
    for (let i = 0; i < 3; i++) {
      store.seed({ type: "slow_job", idempotency_key: `seq:${i}` });
    }
    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];
    const slowHandler: JobHandler = async (job) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(job.id);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      return { status: "completed", message: "done" };
    };
    const summary = await runDueJobs({
      store,
      ctx: baseContext(),
      handlers: { slow_job: slowHandler },
    });
    expect(summary.completed).toBe(3);
    expect(maxInFlight).toBe(1);
    expect(order).toHaveLength(3);
  });
});
