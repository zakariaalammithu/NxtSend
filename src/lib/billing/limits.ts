/**
 * Plan-limit / usage enforcement helpers.
 *
 * Pure functions over `planLimits` (src/lib/utils.ts, via PLAN_CATALOG).
 * Consumers: the usage_rollup background job (flags workspaces over
 * quota in its run log) and any future server-side create/import path
 * that needs a quota decision. Enforcement is a check, not a guess:
 * `used` must come from a real count (DB row count or usage_records).
 *
 * SEC-15: limits are now ENFORCED at the create/import call sites
 * (lead-create, CSV import, campaign-create, account-connect), not
 * merely measured by the rollup. The call sites resolve the
 * workspace's effective plan through resolveWorkspaceEntitlement
 * (never through workspaces.plan — SEC-01), count the live rows,
 * and call assertCanAdd() BEFORE inserting. A limit breach throws
 * PlanLimitError, whose message is safe to surface to the caller.
 * Honest limit: the count-then-insert check is not atomic — two
 * concurrent creates can both pass and overshoot by one. True
 * atomicity would need a DB-side constraint/trigger; that is not
 * built here, and the overshoot window is one row per race.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { PlanLimit } from "@/lib/utils";
import { PLAN_CATALOG } from "./plans";
import type { PlanType } from "@/types";

export type UsageMetric = keyof PlanLimit;

export interface LimitCheck {
  plan: PlanType;
  metric: UsageMetric;
  limit: number;
  used: number;
  remaining: number;
  percentUsed: number;
  allowed: boolean;
}

export function checkLimit(
  plan: PlanType,
  metric: UsageMetric,
  used: number
): LimitCheck {
  const limit = PLAN_CATALOG[plan].limits[metric];
  const safeUsed = Math.max(0, Math.floor(used));
  return {
    plan,
    metric,
    limit,
    used: safeUsed,
    remaining: Math.max(0, limit - safeUsed),
    percentUsed: limit > 0 ? Math.min(100, Math.round((safeUsed / limit) * 100)) : 100,
    allowed: safeUsed < limit,
  };
}

/** Would adding `additional` units of `metric` stay within the plan? */
export function canAdd(
  plan: PlanType,
  metric: UsageMetric,
  used: number,
  additional: number
): boolean {
  const limit = PLAN_CATALOG[plan].limits[metric];
  return Math.max(0, Math.floor(used)) + Math.max(0, Math.floor(additional)) <= limit;
}

/**
 * Thrown when a create/import would exceed the workspace's plan
 * quota (SEC-15). Carries the numbers so callers can render an
 * honest "X of Y used" message; `message` is safe to show to the
 * workspace member (no internals).
 */
export class PlanLimitError extends Error {
  readonly plan: PlanType;
  readonly metric: UsageMetric;
  readonly limit: number;
  readonly used: number;
  readonly additional: number;
  readonly code = "plan_limit_exceeded" as const;

  constructor(plan: PlanType, metric: UsageMetric, used: number, additional: number) {
    const limit = PLAN_CATALOG[plan].limits[metric];
    super(
      `Your ${plan} plan allows ${limit.toLocaleString()} ${metric} ` +
        `(${used.toLocaleString()} used). Adding ${additional.toLocaleString()} more would exceed the limit — upgrade your plan to add more.`
    );
    this.name = "PlanLimitError";
    this.plan = plan;
    this.metric = metric;
    this.limit = limit;
    this.used = Math.max(0, Math.floor(used));
    this.additional = Math.max(0, Math.floor(additional));
  }
}

/**
 * Throws PlanLimitError when adding `additional` units of `metric`
 * would exceed the plan's quota. Pure — the caller supplies the
 * already-measured `used` count.
 */
export function assertCanAdd(
  plan: PlanType,
  metric: UsageMetric,
  used: number,
  additional: number
): void {
  if (!canAdd(plan, metric, used, additional)) {
    throw new PlanLimitError(plan, metric, used, additional);
  }
}

/**
 * Async enforcement used by the repository call sites: resolves the
 * effective plan, counts the live rows, and asserts the quota — all
 * before the insert. `resolvePlan` / `countUsed` are injected so the
 * decision is unit-testable without a Supabase client; the repos pass
 * closures over resolveWorkspaceEntitlement + a count query.
 */
export async function enforcePlanLimit(input: {
  metric: UsageMetric;
  additional: number;
  resolvePlan: () => Promise<PlanType>;
  countUsed: () => Promise<number>;
}): Promise<{ plan: PlanType; used: number; limit: number }> {
  const plan = await input.resolvePlan();
  const used = await input.countUsed();
  assertCanAdd(plan, input.metric, used, input.additional);
  return { plan, used, limit: PLAN_CATALOG[plan].limits[input.metric] };
}

// ── usage_rollup enqueue (SEC-15) ────────────────────────────────────────────
// The usage_rollup handler existed but nothing ever enqueued it (only a
// demo seed), so plan usage was never recomputed. The daily cron
// (/api/jobs/run, vercel.json 09:00 UTC) must call
// enqueueDailyUsageRollup(admin) on every live tick — one job per UTC
// day, idempotency-keyed so a repeated tick never double-enqueues.
// NOTE: the call site lives in src/app/api/jobs/run/route.ts, which is
// outside this wave's file scope; the helper is provided here so the
// wiring is a one-line call. Until it is wired, the rollup still never
// runs — see the repair report.

export function usageRollupKey(date: Date = new Date()): string {
  return `usage-rollup:${date.toISOString().slice(0, 10)}`;
}

/**
 * Enqueues today's `usage_rollup` job (service role). Returns true
 * when a new job row was created, false when today's rollup was
 * already enqueued/completed.
 */
export async function enqueueDailyUsageRollup(
  admin: SupabaseClient,
  now: Date = new Date()
): Promise<boolean> {
  const { data, error } = await admin
    .from("jobs")
    .upsert(
      {
        workspace_id: null,
        type: "usage_rollup",
        payload: { source: "daily_cron" },
        idempotency_key: usageRollupKey(now),
        status: "pending",
        run_after: now.toISOString(),
      },
      { onConflict: "idempotency_key", ignoreDuplicates: true }
    )
    .select("id");
  if (error) {
    throw new Error(`Failed to enqueue usage_rollup job: ${error.message}`);
  }
  return (data ?? []).length > 0;
}

export function summarizeUsage(
  plan: PlanType,
  counts: Partial<Record<UsageMetric, number>>
): LimitCheck[] {
  return (Object.keys(PLAN_CATALOG[plan].limits) as UsageMetric[]).map(
    (metric) => checkLimit(plan, metric, counts[metric] ?? 0)
  );
}

/** Metrics at or over quota, for alerting/logging. */
export function overLimitMetrics(checks: LimitCheck[]): LimitCheck[] {
  return checks.filter((c) => !c.allowed);
}
