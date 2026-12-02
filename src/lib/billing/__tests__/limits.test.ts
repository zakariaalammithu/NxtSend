/**
 * Plan-limit enforcement (SEC-15).
 *
 * Pins: free 500 leads / 3 campaigns / 1 account / 1000 emails,
 * starter 2000/10/3/10000, growth 10000/50/10/100000, agency
 * 100000/999/50/1000000 (from planLimits). PlanLimitError carries the
 * numbers and a user-safe message; enforcePlanLimit refuses a create
 * that would exceed the quota; the usage_rollup enqueue is
 * idempotency-keyed per UTC day.
 */
import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  checkLimit,
  canAdd,
  PlanLimitError,
  assertCanAdd,
  enforcePlanLimit,
  usageRollupKey,
  enqueueDailyUsageRollup,
} from "../limits";
import { PLAN_CATALOG } from "../plans";

describe("checkLimit / canAdd — plan quotas", () => {
  it("free plan: 500 leads, 3 campaigns, 1 account, 1000 emails/month", () => {
    expect(PLAN_CATALOG.free.limits).toMatchObject({
      leads: 500,
      campaigns: 3,
      accounts: 1,
      emailsPerMonth: 1000,
    });
    expect(checkLimit("free", "leads", 499).allowed).toBe(true);
    expect(checkLimit("free", "leads", 500).allowed).toBe(false);
    expect(checkLimit("free", "leads", 500).remaining).toBe(0);
  });

  it("adding exactly up to the limit is allowed; one more is not", () => {
    expect(canAdd("starter", "campaigns", 9, 1)).toBe(true);
    expect(canAdd("starter", "campaigns", 9, 2)).toBe(false);
    expect(canAdd("growth", "accounts", 10, 1)).toBe(false);
    expect(canAdd("agency", "leads", 99999, 1)).toBe(true);
  });
});

describe("PlanLimitError", () => {
  it("carries plan/metric/limit/used/additional + code + a user-safe message", () => {
    const err = new PlanLimitError("free", "leads", 500, 1);
    expect(err.code).toBe("plan_limit_exceeded");
    expect(err.plan).toBe("free");
    expect(err.metric).toBe("leads");
    expect(err.limit).toBe(500);
    expect(err.used).toBe(500);
    expect(err.additional).toBe(1);
    expect(err.message).toMatch(/free plan allows 500 leads/);
    expect(err.message).toMatch(/500 used/);
    expect(err.message).not.toMatch(/workspaces|subscription|PostgREST/i);
  });
});

describe("assertCanAdd", () => {
  it("passes below the limit, throws PlanLimitError at/over it", () => {
    expect(() => assertCanAdd("free", "leads", 499, 1)).not.toThrow();
    expect(() => assertCanAdd("free", "leads", 500, 1)).toThrow(PlanLimitError);
    expect(() => assertCanAdd("free", "leads", 400, 200)).toThrow(PlanLimitError);
    expect(() => assertCanAdd("free", "leads", 400, 100)).not.toThrow();
  });
});

describe("enforcePlanLimit", () => {
  const plan = () => Promise.resolve("free" as const);
  it("resolves plan + count, allows the create, returns the numbers", async () => {
    const out = await enforcePlanLimit({
      metric: "campaigns",
      additional: 1,
      resolvePlan: plan,
      countUsed: () => Promise.resolve(2),
    });
    expect(out).toEqual({ plan: "free", used: 2, limit: 3 });
  });

  it("refuses the create when the quota is exhausted", async () => {
    await expect(
      enforcePlanLimit({
        metric: "campaigns",
        additional: 1,
        resolvePlan: plan,
        countUsed: () => Promise.resolve(3),
      })
    ).rejects.toThrow(PlanLimitError);
  });

  it("a bulk import is refused as a whole when it does not fit", async () => {
    await expect(
      enforcePlanLimit({
        metric: "leads",
        additional: 250,
        resolvePlan: plan,
        countUsed: () => Promise.resolve(400),
      })
    ).rejects.toThrow(PlanLimitError);
  });
});

describe("usage_rollup enqueue (SEC-15)", () => {
  it("usageRollupKey is one key per UTC day", () => {
    expect(usageRollupKey(new Date("2026-12-03T23:59:59Z"))).toBe("usage-rollup:2026-12-03");
    expect(usageRollupKey(new Date("2026-12-04T00:00:01Z"))).toBe("usage-rollup:2026-12-04");
  });

  function fakeAdmin(insertedRows: unknown[]) {
    let captured: Record<string, unknown> | null = null;
    return {
      captured: () => captured,
      client: {
        from: () => ({
          upsert: (payload: Record<string, unknown>) => {
            captured = payload;
            return {
              select: async () => ({ data: insertedRows, error: null }),
            };
          },
        }),
      } as unknown as SupabaseClient,
    };
  }

  it("enqueues today's rollup with the day's idempotency key", async () => {
    const admin = fakeAdmin([{ id: "job-1" }]);
    const created = await enqueueDailyUsageRollup(admin.client, new Date("2026-12-03T08:00:00Z"));
    expect(created).toBe(true);
    const payload = admin.captured();
    expect(payload).toMatchObject({
      type: "usage_rollup",
      idempotency_key: "usage-rollup:2026-12-03",
      status: "pending",
    });
  });

  it("returns false when today's rollup was already enqueued (no duplicate)", async () => {
    const admin = fakeAdmin([]);
    const created = await enqueueDailyUsageRollup(admin.client, new Date("2026-12-03T08:00:00Z"));
    expect(created).toBe(false);
  });
});
