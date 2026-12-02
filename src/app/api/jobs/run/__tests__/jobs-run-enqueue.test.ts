/**
 * usage_rollup + generic webhook_retry enqueue tests (API-05).
 *
 * Both handlers are real but nothing enqueued them, so they never
 * ran. The daily cron tick now enqueues one usage_rollup job per
 * UTC month and one generic webhook_retry job per UTC day, both
 * idempotency-keyed so a repeated tick never double-enqueues.
 * The fake Supabase admin captures the upsert — no database.
 */

import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  usageRollupKey,
  genericWebhookRetryKey,
  enqueueMonthlyUsageRollup,
  enqueueDailyGenericWebhookRetry,
} from "@/lib/jobs/cron-enqueue";

interface UpsertCall {
  table: string;
  row: Record<string, unknown>;
  opts: Record<string, unknown>;
}

function fakeAdmin(
  calls: UpsertCall[],
  opts: { data?: Array<{ id: string }>; error?: { message: string } } = {}
): SupabaseClient {
  const chain = {
    upsert: (row: Record<string, unknown>, upsertOpts: Record<string, unknown>) => {
      calls.push({ table: "jobs", row, opts: upsertOpts });
      return {
        select: async () => ({ data: opts.data ?? [{ id: "job_1" }], error: opts.error ?? null }),
      };
    },
  };
  return {
    from: () => chain,
  } as unknown as SupabaseClient;
}

describe("usage_rollup / webhook_retry enqueue keys (API-05)", () => {
  it("usageRollupKey is month-scoped and stable within the month", () => {
    expect(usageRollupKey(new Date("2026-12-03T06:00:00Z"))).toBe("usage-rollup:2026-12");
    expect(usageRollupKey(new Date("2026-12-31T23:59:59Z"))).toBe("usage-rollup:2026-12");
    expect(usageRollupKey(new Date("2027-01-01T00:00:00Z"))).toBe("usage-rollup:2027-01");
  });

  it("genericWebhookRetryKey is day-scoped", () => {
    expect(genericWebhookRetryKey(new Date("2026-12-03T06:00:00Z"))).toBe(
      "webhook-retry:2026-12-03"
    );
    expect(genericWebhookRetryKey(new Date("2026-12-04T06:00:00Z"))).toBe(
      "webhook-retry:2026-12-04"
    );
  });

  it("enqueueMonthlyUsageRollup upserts a month-keyed usage_rollup job", async () => {
    const calls: UpsertCall[] = [];
    const created = await enqueueMonthlyUsageRollup(
      fakeAdmin(calls),
      new Date("2026-12-03T06:00:00Z")
    );
    expect(created).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].row).toMatchObject({
      workspace_id: null,
      type: "usage_rollup",
      idempotency_key: "usage-rollup:2026-12",
      status: "pending",
    });
    expect(calls[0].opts).toMatchObject({
      onConflict: "idempotency_key",
      ignoreDuplicates: true,
    });
  });

  it("enqueueMonthlyUsageRollup returns false when the month job already exists", async () => {
    const calls: UpsertCall[] = [];
    const created = await enqueueMonthlyUsageRollup(
      fakeAdmin(calls, { data: [] }),
      new Date("2026-12-03T06:00:00Z")
    );
    expect(created).toBe(false);
  });

  it("enqueueDailyGenericWebhookRetry upserts a day-keyed webhook_retry job", async () => {
    const calls: UpsertCall[] = [];
    const created = await enqueueDailyGenericWebhookRetry(
      fakeAdmin(calls),
      new Date("2026-12-03T06:00:00Z")
    );
    expect(created).toBe(true);
    expect(calls[0].row).toMatchObject({
      workspace_id: null,
      type: "webhook_retry",
      idempotency_key: "webhook-retry:2026-12-03",
      status: "pending",
    });
  });

  it("enqueue failures throw (the route reports them, never silently drops)", async () => {
    await expect(
      enqueueMonthlyUsageRollup(
        fakeAdmin([], { error: { message: "db down" } }),
        new Date("2026-12-03T06:00:00Z")
      )
    ).rejects.toThrow(/Failed to enqueue usage_rollup/);
    await expect(
      enqueueDailyGenericWebhookRetry(
        fakeAdmin([], { error: { message: "db down" } }),
        new Date("2026-12-03T06:00:00Z")
      )
    ).rejects.toThrow(/Failed to enqueue webhook_retry/);
  });
});
