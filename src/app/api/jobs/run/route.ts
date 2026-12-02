import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "crypto";
import { createAdminClient } from "@/lib/supabase/server";
import { getDataMode } from "@/lib/data/mode";
import { isConfiguredValue } from "@/lib/env";
import { runDueJobs } from "@/lib/jobs/runner";
import { createJobHandlers } from "@/lib/jobs/handlers";
import { enqueueDailyPlatformWebhookRetries } from "@/lib/jobs/producer";
import {
  enqueueMonthlyUsageRollup,
  enqueueDailyGenericWebhookRetry,
  enqueueDailyCampaignActivation,
} from "@/lib/jobs/cron-enqueue";
import { enqueueDailyUsageRollup } from "@/lib/billing/limits";
import { createSupabaseJobStore, InMemoryJobStore } from "@/lib/jobs/store";
import { createSupabaseJobsContext } from "@/lib/jobs/context";
import { processDueScheduledRepliesLive } from "@/lib/scheduled-replies/process";
import type { JobsContext } from "@/lib/jobs/types";

/**
 * /api/jobs/run — background job worker, invoked by Vercel Cron.
 *
 * Vercel Cron sends GET with `Authorization: Bearer <CRON_SECRET>`
 * (Vercel sets that header automatically when CRON_SECRET exists in the
 * project env). POST with either that header or `x-cron-secret` works
 * too, for manual/external schedulers. When CRON_SECRET is unset the
 * route refuses (503) — an unauthenticated job trigger is never armed.
 * The comparison is constant-time (hash-then-compare, like the admin
 * bootstrap route).
 *
 * In Demo Mode there is no database: the runner executes against
 * in-memory stores (empty unless seeded in-process) and the response is
 * labelled demo — nothing persistent is claimed.
 *
 * API-06 / Vercel Hobby limitation: vercel.json schedules exactly
 * ONE cron — 09:00 UTC daily → /api/jobs/run. Vercel's Hobby plan
 * allows only daily crons, so NO sub-daily cron entry may be added
 * (adding one could break deployment). Everything time-sensitive
 * therefore rides this daily tick: the platform webhook retries,
 * the generic webhook_retry, the monthly usage_rollup, and the due
 * scheduled inbox replies (which consequently send at most once a
 * day, at ~09:00 UTC — the scheduled-replies UI must say so).
 * /api/cron/scheduled-replies exists as a guarded manual trigger
 * for operators, but it is NOT on any schedule.
 */

/** PERF-04: a tick slower than this is logged as a warning. */
const SLOW_TICK_MS = 120_000;

function secretsMatch(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function providedSecret(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice("Bearer ".length);
  return req.headers.get("x-cron-secret");
}

async function handle(req: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!isConfiguredValue(cronSecret)) {
    return NextResponse.json(
      {
        error:
          "CRON_SECRET is not configured. The jobs worker is disabled rather than left unauthenticated (see SETUP.md).",
      },
      { status: 503 }
    );
  }
  if (!secretsMatch(providedSecret(req), cronSecret as string)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createAdminClient();
  if (!admin || getDataMode() === "demo") {
    const tickStartedAt = Date.now();
    const summary = await runDueJobs({
      store: new InMemoryJobStore(),
      ctx: emptyContext(),
      handlers: createJobHandlers(),
    });
    console.info("[NxtSend] jobs/run tick", {
      mode: "demo",
      durationMs: Date.now() - tickStartedAt,
      processed: summary.processed,
      completed: summary.completed,
      failed: summary.failed,
      skipped: summary.skipped,
      reapedStale: summary.reapedStale,
    });
    return NextResponse.json({
      mode: "demo",
      ...summary,
      note: "Demo Mode: no database is connected, so no persistent jobs exist. Summary covers in-memory jobs only (normally zero).",
    });
  }

  // Daily webhook-retry tick (both platforms): enqueue today's
  // `zapier_webhook_retry` + `n8n_webhook_retry` jobs
  // (idempotency-keyed per UTC day, so a repeated tick never
  // double-enqueues) before draining due jobs. A failure here is
  // reported, never fatal to the jobs summary — already-enqueued
  // jobs still run.
  let webhookRetryEnqueue: Record<string, unknown>;
  try {
    webhookRetryEnqueue = {
      ...(await enqueueDailyPlatformWebhookRetries(admin)),
    };
  } catch (err) {
    webhookRetryEnqueue = {
      error: err instanceof Error ? err.message : "webhook-retry enqueue failed",
    };
  }

  // API-05: enqueue the monthly usage_rollup + the daily generic
  // webhook_retry (both handlers are real; neither was ever
  // enqueued). Same "reported, never fatal" pattern as above.
  let usageRollupEnqueue: Record<string, unknown>;
  try {
    usageRollupEnqueue = { enqueued: await enqueueMonthlyUsageRollup(admin) };
  } catch (err) {
    usageRollupEnqueue = {
      error: err instanceof Error ? err.message : "usage-rollup enqueue failed",
    };
  }
  // SEC-15: enqueue today's daily usage_rollup too (day-keyed, so a
  // repeated tick never double-enqueues). The monthly rollup above
  // recomputes the current month; the daily rollup keeps per-day
  // usage_records fresh for plan-limit checks.
  let dailyUsageRollupEnqueue: Record<string, unknown>;
  try {
    dailyUsageRollupEnqueue = {
      enqueued: await enqueueDailyUsageRollup(admin),
    };
  } catch (err) {
    dailyUsageRollupEnqueue = {
      error:
        err instanceof Error ? err.message : "daily usage-rollup enqueue failed",
    };
  }
  let genericWebhookRetryEnqueue: Record<string, unknown>;
  try {
    genericWebhookRetryEnqueue = {
      enqueued: await enqueueDailyGenericWebhookRetry(admin),
    };
  } catch (err) {
    genericWebhookRetryEnqueue = {
      error:
        err instanceof Error ? err.message : "generic webhook-retry enqueue failed",
    };
  }
  // WF-17: enqueue today's campaign_activation job (day-keyed, so a
  // repeated tick never double-enqueues). The handler flips due
  // "scheduled" campaigns to "active" at their start time.
  let campaignActivationEnqueue: Record<string, unknown>;
  try {
    campaignActivationEnqueue = {
      enqueued: await enqueueDailyCampaignActivation(admin),
    };
  } catch (err) {
    campaignActivationEnqueue = {
      error:
        err instanceof Error
          ? err.message
          : "campaign-activation enqueue failed",
    };
  }

  // PERF-04 (log-based half): time the drain and log one structured
  // line per tick, with a warning when jobs failed or the tick was
  // slow. Independent jobs run concurrently in the runner's bounded
  // pool (concurrency 4 — see src/lib/jobs/runner.ts); the pool is
  // small because the daily tick enqueues only a handful of jobs,
  // and every job is atomically claimed + idempotency-keyed, so two
  // runners can never execute the same job twice.
  const tickStartedAt = Date.now();
  const summary = await runDueJobs({
    store: createSupabaseJobStore(admin),
    ctx: createSupabaseJobsContext(admin),
    handlers: createJobHandlers(),
    concurrency: 4,
  });
  const tickDurationMs = Date.now() - tickStartedAt;
  const tickLog = {
    mode: "live",
    durationMs: tickDurationMs,
    processed: summary.processed,
    completed: summary.completed,
    failed: summary.failed,
    skipped: summary.skipped,
    reapedStale: summary.reapedStale,
  };
  console.info("[NxtSend] jobs/run tick", tickLog);
  if (summary.failed > 0) {
    console.warn("[NxtSend] jobs/run tick had failed jobs", tickLog);
  }
  if (tickDurationMs > SLOW_TICK_MS) {
    console.warn("[NxtSend] jobs/run tick was slow", tickLog);
  }
  // Due scheduled inbox replies ride the same daily tick: the worker
  // sends them through the existing sendInboxReply path (stable
  // idempotency key per row — a repeated tick can never double-send).
  // A failure here is reported, never fatal to the jobs summary.
  // API-06: they send at most once a day, at ~09:00 UTC, because
  // the Hobby plan allows only this one daily cron — there is no
  // sub-daily schedule to add (/api/cron/scheduled-replies is a
  // manual operator trigger only).
  let scheduledReplies: Record<string, unknown>;
  try {
    scheduledReplies = { ...(await processDueScheduledRepliesLive(admin)) };
  } catch (err) {
    scheduledReplies = {
      error: err instanceof Error ? err.message : "scheduled-replies run failed",
    };
  }
  return NextResponse.json({
    mode: "live",
    ...summary,
    webhookRetryEnqueue,
    usageRollupEnqueue,
    dailyUsageRollupEnqueue,
    genericWebhookRetryEnqueue,
    campaignActivationEnqueue,
    scheduledReplies,
  });
}

function emptyContext(): JobsContext {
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
    getSequenceExecutor() {
      // Demo Mode server context: demo data lives in the browser demo
      // store, which this worker cannot read. The follow_up_due
      // handler records an honest skip; demo sequences execute via
      // the in-app demo runner (campaign page).
      return null;
    },
  };
}

export async function POST(req: Request) {
  return handle(req);
}

export async function GET(req: Request) {
  return handle(req);
}
