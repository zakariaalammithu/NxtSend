/**
 * Job runner — claims due jobs, executes them once, logs every run.
 *
 * Claiming rules (WF-03):
 *   - due = status pending with run_after <= now, or status failed with
 *     attempts remaining and run_after <= now (backoff).
 *   - each job is claimed ATOMICALLY (`store.claimJob`: a conditional
 *     update that only flips `pending`/`failed` → `running`) before
 *     anything runs, so two concurrent `/api/jobs/run` invocations can
 *     never execute the same job twice — the loser sees a null claim
 *     and records a skip.
 *   - before listing due jobs, the staleness reaper fails any job
 *     stuck in `running` for more than STALE_AFTER_MS (10 minutes) so
 *     a crashed worker can never strand a job forever.
 *   - every handler runs under a timeout (`maxDurationMs`, default 10
 *     minutes): on timeout the job is failed with backoff like any
 *     other handler failure. (The timeout stops waiting — it cannot
 *     cancel work already in flight inside the handler.)
 *   - a job whose idempotency_key already completed (another row) is
 *     marked "skipped" without executing — idempotent re-runs are safe.
 *   - handler failure requeues with a 15-minute backoff until
 *     max_attempts, then the job stays "failed" with the last error.
 *   - PERF-04: claimed jobs run in a bounded pool (`concurrency`,
 *     default 1 = sequential). Claims happen first, sequentially,
 *     so the atomic-claim guarantee is exact under concurrency;
 *     results are reported in due-list order.
 */

import type { JobStore, JobsContext, JobHandler, JobRecord } from "./types";

export interface RunSummary {
  processed: number;
  completed: number;
  failed: number;
  skipped: number;
  /** Jobs reclaimed from a stuck `running` state by this tick's reaper. */
  reapedStale: number;
  results: Array<{
    jobId: string;
    type: string;
    status: "completed" | "failed" | "skipped";
    message: string;
  }>;
}

const FAILURE_BACKOFF_MS = 15 * 60_000;
/** WF-03: a `running` job older than this is presumed crashed. */
export const STALE_RUNNING_AFTER_MS = 10 * 60_000;
/** WF-03: default per-handler wall-clock budget. */
export const DEFAULT_MAX_DURATION_MS = 10 * 60_000;

export async function runDueJobs(deps: {
  store: JobStore;
  ctx: JobsContext;
  handlers: Record<string, JobHandler>;
  now?: Date;
  limit?: number;
  /** Per-handler timeout in ms (default 10 minutes). */
  maxDurationMs?: number;
  /**
   * PERF-04: how many claimed jobs run at once (default 1 =
   * sequential). Jobs are independent by construction — each is
   * atomically claimed (WF-03) and idempotency-keyed, and handlers
   * only share the store through atomic operations (step-execution
   * claims, conditional updates) — so a small pool is safe. Keep it
   * small (the daily tick enqueues at most a handful of jobs) and
   * keep 1 as the default for test callers that rely on order.
   */
  concurrency?: number;
}): Promise<RunSummary> {
  const now = deps.now ?? new Date();
  const summary: RunSummary = {
    processed: 0,
    completed: 0,
    failed: 0,
    skipped: 0,
    reapedStale: 0,
    results: [],
  };

  // Staleness reaper first: reclaim jobs a crashed worker left in
  // `running` so they become due again on this tick (with backoff).
  try {
    summary.reapedStale = await deps.store.reapStaleRunningJobs(
      now.toISOString(),
      new Date(now.getTime() - STALE_RUNNING_AFTER_MS).toISOString()
    );
  } catch (err) {
    // A reaper failure must not block the whole tick; the jobs stay
    // stuck, but due jobs still run. The failure is visible in the log.
    console.error("[NxtSend] Job staleness reaper failed:", err);
  }

  const due = await deps.store.listDueJobs(now.toISOString(), deps.limit ?? 25);
  const concurrency = Math.max(1, Math.floor(deps.concurrency ?? 1));

  // PERF-04: claim first (sequential, fast conditional updates),
  // then execute the claimed jobs in a bounded pool. Claiming up
  // front keeps the atomic-claim guarantee exact under concurrency:
  // two runners can never execute the same job, and within this tick
  // each job is claimed at most once. Results stay in due-list
  // order so the summary is stable regardless of finish order.
  const claimedJobs: JobRecord[] = [];
  const resultById = new Map<
    string,
    { jobId: string; type: string; status: "completed" | "failed" | "skipped"; message: string }
  >();
  for (const job of due) {
    // Atomic claim: exactly one concurrent runner wins each job.
    const claimed = await deps.store.claimJob(job.id);
    if (!claimed) {
      summary.processed++;
      resultById.set(job.id, {
        jobId: job.id,
        type: job.type,
        status: "skipped",
        message: "Already claimed by another worker — skipped.",
      });
      continue;
    }
    summary.processed++;
    claimedJobs.push(claimed);
  }

  // Bounded pool: at most `concurrency` handlers in flight.
  let next = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, claimedJobs.length) },
    async () => {
      while (next < claimedJobs.length) {
        const job = claimedJobs[next++];
        const outcome = await runOneJob(
          deps.store,
          deps.handlers,
          deps.ctx,
          job,
          now,
          deps.maxDurationMs ?? DEFAULT_MAX_DURATION_MS
        );
        resultById.set(job.id, {
          jobId: job.id,
          type: job.type,
          status: outcome.status,
          message: outcome.message,
        });
      }
    }
  );
  await Promise.all(workers);

  for (const job of due) {
    const result = resultById.get(job.id);
    if (!result) continue;
    summary.results.push(result);
    if (result.status === "completed") summary.completed++;
    else if (result.status === "failed") summary.failed++;
    else summary.skipped++;
  }

  return summary;
}

async function runOneJob(
  store: JobStore,
  handlers: Record<string, JobHandler>,
  ctx: JobsContext,
  job: JobRecord,
  now: Date,
  maxDurationMs: number
): Promise<{ status: "completed" | "failed" | "skipped"; message: string }> {
  // Idempotency: the same logical job already completed under this key.
  if (await store.hasCompletedWithKey(job.idempotency_key, job.id)) {
    await store.updateJob(job.id, {
      status: "skipped",
      last_error: null,
      completed_at: now.toISOString(),
    });
    const run = await store.createRun(job.id);
    await store.finishRun(
      run.id,
      "skipped",
      `Idempotent skip: another job with key "${job.idempotency_key}" already completed.`
    );
    return {
      status: "skipped",
      message: "Duplicate of an already-completed job (idempotency key).",
    };
  }

  const handler = handlers[job.type];
  const run = await store.createRun(job.id);

  if (!handler) {
    const message = `Unknown job type "${job.type}" — no handler registered.`;
    await store.finishRun(run.id, "skipped", message);
    await store.updateJob(job.id, {
      status: "skipped",
      last_error: message,
      completed_at: now.toISOString(),
    });
    return { status: "skipped", message };
  }

  try {
    const outcome = await runWithTimeout(handler(job, ctx), maxDurationMs);
    await store.finishRun(run.id, outcome.status, outcome.message);
    if (outcome.status === "completed") {
      await store.updateJob(job.id, {
        status: "completed",
        last_error: null,
        completed_at: now.toISOString(),
      });
    } else if (outcome.status === "skipped") {
      await store.updateJob(job.id, {
        status: "skipped",
        last_error: outcome.message,
        completed_at: now.toISOString(),
      });
    } else {
      await applyFailure(store, job, outcome.message, now);
    }
    return outcome;
  } catch (err) {
    const message = err instanceof Error ? err.message : "handler threw";
    await store.finishRun(run.id, "failed", message);
    await applyFailure(store, job, message, now);
    return { status: "failed", message };
  }
}

/**
 * Races a handler promise against a wall-clock timeout. On timeout
 * the returned promise rejects with a `JobTimeoutError`-style message;
 * the handler's own work is NOT cancelled (JS cannot cancel it) — the
 * runner simply stops waiting, fails the job with backoff, and the
 * staleness reaper is the backstop for any row the handler later
 * leaves in `running`.
 */
async function runWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `Job handler timed out after ${ms} ms (maxDuration ${ms} ms exceeded).`
              )
            ),
          ms
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function applyFailure(
  store: JobStore,
  job: JobRecord,
  message: string,
  now: Date
): Promise<void> {
  // `job` is the CLAIMED record, so `job.attempts` already includes
  // this run's increment (claimJob bumps it). Do not add 1 again.
  const attempts = job.attempts;
  const exhausted = attempts >= job.max_attempts;
  await store.updateJob(job.id, {
    status: "failed",
    last_error: message,
    completed_at: exhausted ? now.toISOString() : null,
    run_after: exhausted
      ? job.run_after
      : new Date(now.getTime() + FAILURE_BACKOFF_MS).toISOString(),
  });
}
