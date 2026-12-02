# NxtSend — API & Backend Audit

**Audited commit:** `3a39839` — 2026-12-02.
**Status taxonomy:** PASS / PARTIAL / FAIL / MISSING / NOT TESTABLE / BLOCKED.

## 1. API surface inventory (counted 2026-12-02)

| Item | Count / fact | Evidence |
|---|---|---|
| API routes (`src/app/api/**/route.ts`) | **318** | `find src/app/api -name route.ts \| wc -l` |
| Automation-platform v1 APIs | **210 (66%)** of all routes | Six platforms; 191 v1 routes counted by worker 6 (Zapier 26, others 33 each) + shared helpers |
| Top-level `/api/campaigns`, `/api/leads`, `/api/accounts` | **Do not exist** | Core writes go direct from browser to Supabase (RLS) or to localStorage in demo mode |
| Files in `src/` | 1,204 | Worker inventory |
| Migrations | 33 (`001–031, 036, 038`; `032–035, 037` do not exist) | `ls supabase/migrations/` |

**Assessment:** the API surface is dominated by the integration platforms, while the product's own core entities have no REST layer at all. That is an architectural choice (browser → Supabase via RLS), not a bug in itself — but it means core writes bypass any server-side validation, rate limiting, or business-rule enforcement the API layer could provide. Combined with "zod in 0 of 318 API routes", it leaves the write path thin.

## 2. Routes & handlers

| Area | Status | Evidence / notes |
|---|---|---|
| REST v1 auth (`withRestRoute` → `resolveRestContext`) | PASS | API-key/OAuth, tier read/write, demo refused 503 — `src/lib/integrations/rest/route-helpers.ts:116+`, `src/lib/integrations/rest/auth.ts` |
| Jobs / cron auth | PASS | `CRON_SECRET` required (`Authorization: Bearer` or `x-cron-secret`, constant-time compare); refuses when unset — `src/app/api/jobs/run/route.ts:17-54`, `src/app/api/cron/scheduled-replies/route.ts:11-60` |
| Billing checkout | PASS | Session-authenticated, workspace server-resolved, free rejected (400), duplicate guard 409 — `checkout/route.ts:102-158` |
| Billing portal / invoices | PASS | Delegated to Stripe; invoices read live (max 12) — `portal/route.ts`, `invoices/route.ts` |
| Stripe webhook | PASS | SDK `constructEvent` over raw body; idempotency via `billing_events` (record-before-apply, delete-on-failure); failures to `billing_webhook_failures` (migration 017) — `src/lib/billing/webhook.ts:1-314` |
| Admin API gating | PASS | `requireAdminApi()` reads role from `profiles` row via caller session; 503/401/403 — `src/lib/admin/server-auth.ts:30-118` |
| Demo-mode admin APIs | PARTIAL | `resolveAdminGate()` returns demo mode with no session check; `platform-server` admin routes serve/mutate in-process demo store — `platform-server.ts:114-122` |
| No client-supplied `workspace_id` trusted | PASS | Grep over all 318 routes found no `workspace_id` from body/query/params; workspace resolved server-side — `resolveServerWorkspaceId` |
| Input validation (API) | FAIL | **zod in 9 client-side forms, 0 of 318 API routes** |
| CSRF | FAIL | No CSRF checks |
| CSP header | FAIL | No CSP header |
| Rate limiting | PARTIAL | In-memory per-instance only; REST/MCP/support routes only |
| Error handling | PARTIAL | Inconsistent; silent `.catch(()=>null)` fail-open safety reads (see §5) |
| Pagination (API) | FAIL | `listLeads` no limit; inbox messages unbounded; `listDue` unbounded; stats `.limit(5000)` |

## 3. Sequence executor

| Area | Status | Evidence / notes |
|---|---|---|
| Email step execution | PASS | Real execution path with dedupe claim |
| LinkedIn step execution | FAIL | Every step recorded `skipped`, enrollment advanced, step permanently consumed — `src/lib/executor/core.ts:384-396, 596-610` |
| Condition branches | FAIL | "Step conditions beyond the executor's stop rules are not evaluated" |
| Dedupe (at-most-once claim) | PASS | Unique `(enrollment_id, step_order)` claim |
| `replaceCampaignSteps` | FAIL | Destructive, non-transactional, no version history |
| Warm-up / safety gates | FAIL | Vacuous in production — live counters count only `status='sent'`, never occurring for LinkedIn |
| Working hours | PARTIAL | UTC-only; no workspace timezone |
| Email quota enforcement | PASS | `emailsPerMonth` hard-checked — `src/lib/executor/core.ts:649` |
| Other quota enforcement | FAIL | Leads/campaigns/accounts never checked at create/import |
| N+1 query pattern | FAIL | ~6 sequential queries × 200 enrollments |
| Missing-variable validation | FAIL | `{{frist_name}}` ships literally; 250-char note limit measures unrendered template |
| Silent fail-open safety reads | FAIL | `.catch(()=>null)` on safety reads — a failing safety check reads as "safe" |

## 4. Jobs, queues & scheduling

| Area | Status | Evidence / notes |
|---|---|---|
| Scheduled jobs | PARTIAL | **One daily cron only** — `vercel.json`, `0 6 * * *` → `/api/jobs/run` |
| Queue | MISSING | No real queue — 25 jobs/tick, sequential, non-atomic claiming, no `maxDuration` |
| `usage_rollup` handler | FAIL | Dead code — never enqueued |
| Generic `webhook_retry` handler | FAIL | Dead code — never enqueued |
| Scheduled replies | FAIL | Can be **up to ~24h late** — only the daily 06:00 cron is scheduled |
| Job monitoring (admin) | PASS | Queue/job-runs visible via `src/app/api/admin/queue/route.ts`, `src/lib/jobs/*` |
| Transactions / RPC | MISSING | **Zero database transactions/RPC anywhere** |
| Idempotency (billing) | PASS | `billing_events` ledger (see §2) |
| Idempotency (general) | MISSING | No persistent idempotency ledger outside billing |

## 5. Architecture

| Area | Status | Evidence / notes |
|---|---|---|
| Overall shape | PARTIAL | Next.js App Router + Supabase (Postgres/RLS/Auth) + Stripe + Vercel cron; coherent, but core writes bypass the API layer |
| Caching | MISSING | No shared cache, no Redis |
| Realtime | MISSING | No Realtime subscriptions (inbox has no realtime/polling) |
| Demo mode | PASS | Derived identically in auth, server, and data layers; layers cannot disagree about mode — `src/lib/data/mode.ts:42-56` |
| Demo-mode data | PARTIAL | Campaigns work via localStorage; inbox split-brained (server process memory vs browser localStorage) |
| Service-role hygiene | PASS | `createAdminClient()` server-only, no token persistence — `server.ts:60-89` |
| Secrets handling | PASS | Config-status exposes names + booleans only, never values |
| Dead code | FAIL | `usage_rollup`, `webhook_retry` handlers never enqueued; decorative feature flags removed (good) but dead handlers remain |
| Duplicate logic | PARTIAL | Entitlement resolution duplicated across dashboard usage, executor, and jobs context (single resolver exists — `resolveWorkspaceEntitlement()` — but callers also fall back to `workspaces.plan` inconsistently) |
| Broken imports / incomplete handlers | PARTIAL | No broken imports found by workers; incomplete handlers concentrated in admin (role change) and team (invite/remove) — see `UI_FUNCTIONALITY_CHECKLIST.md` |
| Unhandled promises / leaks | PARTIAL | Silent `.catch(()=>null)` patterns; no systematic unhandled-rejection audit was possible statically |
| Logging | PARTIAL | Audit log real; no dedicated API-request or application-error log viewer |
| Monitoring / alerting | MISSING | None |

## 6. Performance & scalability (static analysis only — no live load test was possible)

| Area | Status | Evidence / notes |
|---|---|---|
| Unbounded reads | FAIL | `listLeads` no limit; inbox messages unbounded; `listDue` unbounded; stats `.limit(5000)` |
| Executor N+1 | FAIL | ~6 sequential queries × 200 enrollments per tick |
| Cron frequency | FAIL | Single daily tick — scheduled replies up to ~24h late; no intraday execution |
| Queue throughput | FAIL | 25 jobs/tick, sequential — cannot scale to concurrent campaigns / multiple accounts |
| Caching | MISSING | No shared cache; every read hits the DB |
| Rate limiting | PARTIAL | In-memory per-instance — ineffective across Vercel instances; REST/MCP/support only |
| Pagination | MISSING | No server-side pagination anywhere (leads, inbox, analytics) |
| Large imports | PARTIAL | CSV import exists; no evidence of chunked/streamed handling for large files |
| Bulk ops | PARTIAL | Bulk delete exists; no bulk edit/tag/assign |
| Concurrent campaigns / accounts | NOT TESTABLE | No live environment; static analysis suggests the sequential executor + daily cron is the bottleneck |
| Page load / API times | NOT TESTABLE | No live measurement possible |
| Monitoring / alerting | MISSING | No APM, no alerts, no SLOs |

**Architectural changes needed (summary; full list in `RECOMMENDED_DEVELOPMENT_ROADMAP.md` P5):** a real queue with atomic claiming and `maxDuration`; transactions for multi-write operations (especially step replacement); server-side pagination + limits on every list endpoint; batched executor queries; a shared cache (Redis) and shared rate limiting; Realtime subscriptions for inbox; more frequent cron (or a scheduler); monitoring/alerting.

## 7. Webhooks

| Area | Status | Evidence / notes |
|---|---|---|
| Stripe webhook (inbound) | PASS | Signature verification + idempotency (see §2) |
| Outbound webhooks (Zapier etc.) | PARTIAL | Webhook outbox exists; subscription secrets stored in **plaintext**; SSRF via DNS rebinding/redirects (hostname-string check only) |
| `webhook_retry` handler | FAIL | Dead code — never enqueued, so failed deliveries are never retried |
| Webhook URL validation | FAIL | Legacy `validateWebhookUrl` allows any https host including private IPs |

## 8. MCP / developer platform

| Area | Status | Evidence / notes |
|---|---|---|
| MCP tools | PASS | Manifest serves 54 tools; registry text still says "18 tools" (stale copy) |
| OAuth 2.1 server | PASS | Shared OAuth 2.1 server (worker 6) |
| REST v1 APIs | PASS | 191 v1 routes; env parity 108/108/108 |
| API keys | PARTIAL | n8n-only scope |
| SDKs | MISSING | None |
| Message-draft endpoint | MISSING | No endpoint (worker 6) |
| Campaign launch | PARTIAL | Dashboard-only launch |
| `get_date_range_report` | BLOCKED | 501 (worker 6) |
| `private_key_jwt` | NOT SUPPORTED | (worker 6) |

## 9. Reproduction notes (for the FAIL items a developer can reproduce statically)

1. **LinkedIn skip:** set a campaign with a LinkedIn step, run the executor (`src/lib/executor/core.ts:596-610`) — step is recorded `skipped`, enrollment advances.
2. **Plan self-upgrade:** as a workspace owner with no subscription row, `PATCH` the `workspaces` row via PostgREST with the anon key setting `plan='agency'` — no `WITH CHECK` blocks it (`001:293-297`); `resolveWorkspaceEntitlement()` then returns Agency quotas (`entitlement.ts:130-150`). Live exploit NOT TESTABLE (no live DB).
3. **Limit bypass:** create campaigns/leads beyond plan limits — no `checkLimit` call exists in any create/import path (grep-confirmed 2026-12-02).
4. **Trial absence:** grep `trial_period_days|trial_end` across `src/` and `supabase/` — zero hits (coordinator, 2026-12-02).
5. **Dead search:** open any dashboard page, type in the header search box — no handler fires.
6. **Team invite fiction:** Settings → Team → Invite — React state updates, no network request, no `workspace_members` insert.
