/**
 * Cron-tick enqueues for the real job handlers nothing enqueued
 * (API-05).
 *
 * The `usage_rollup` handler is real (recomputes per-workspace usage
 * for the current month and upserts usage_records) and the generic
 * `webhook_retry` handler is real (re-attempts due failed legacy
 * webhook deliveries) — but nothing enqueued either of them, so they
 * never ran. The daily /api/jobs/run tick enqueues one
 * `usage_rollup` job per UTC month (workspace_id null = all
 * workspaces) and one generic `webhook_retry` job per UTC day, both
 * idempotency-keyed so a repeated tick never double-enqueues.
 *
 * This lives in a lib module (not in the route file) because Next.js
 * route modules may only export HTTP handlers — exporting helpers
 * from a route file breaks the generated route types. The sibling
 * producer (enqueueDailyPlatformWebhookRetries) lives in
 * ./producer.ts; these two enqueues live here because the route is
 * the file this wave may edit for API-05 and producer.ts belongs to
 * another wave — a future cleanup may merge them into the producer.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

/** `usage-rollup:<yyyy-mm>` — one rollup job per UTC month. */
export function usageRollupKey(now: Date = new Date()): string {
  return `usage-rollup:${now.toISOString().slice(0, 7)}`;
}

/** Enqueues this month's `usage_rollup` job. True when a new row was created. */
export async function enqueueMonthlyUsageRollup(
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

/** `webhook-retry:<yyyy-mm-dd>` — one generic retry job per UTC day. */
export function genericWebhookRetryKey(now: Date = new Date()): string {
  return `webhook-retry:${now.toISOString().slice(0, 10)}`;
}

/** `campaign-activation:<yyyy-mm-dd>` — one activation job per UTC day. */
export function campaignActivationKey(now: Date = new Date()): string {
  return `campaign-activation:${now.toISOString().slice(0, 10)}`;
}

/** Enqueues today's `campaign_activation` job (WF-17). True when a new row was created. */
export async function enqueueDailyCampaignActivation(
  admin: SupabaseClient,
  now: Date = new Date()
): Promise<boolean> {
  const { data, error } = await admin
    .from("jobs")
    .upsert(
      {
        workspace_id: null,
        type: "campaign_activation",
        payload: { source: "daily_cron" },
        idempotency_key: campaignActivationKey(now),
        status: "pending",
        run_after: now.toISOString(),
      },
      { onConflict: "idempotency_key", ignoreDuplicates: true }
    )
    .select("id");
  if (error) {
    throw new Error(
      `Failed to enqueue campaign_activation job: ${error.message}`
    );
  }
  return (data ?? []).length > 0;
}

/** Enqueues today's generic `webhook_retry` job. True when a new row was created. */
export async function enqueueDailyGenericWebhookRetry(
  admin: SupabaseClient,
  now: Date = new Date()
): Promise<boolean> {
  const { data, error } = await admin
    .from("jobs")
    .upsert(
      {
        workspace_id: null,
        type: "webhook_retry",
        payload: { source: "daily_cron" },
        idempotency_key: genericWebhookRetryKey(now),
        status: "pending",
        run_after: now.toISOString(),
      },
      { onConflict: "idempotency_key", ignoreDuplicates: true }
    )
    .select("id");
  if (error) {
    throw new Error(`Failed to enqueue webhook_retry job: ${error.message}`);
  }
  return (data ?? []).length > 0;
}
