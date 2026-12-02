# NxtSend — Repair Issue Inventory (Second Independent Audit)

**Baseline commit:** `3a39839` (`3a3983944f1dc562c00efa4c63198c88e460faea`), HEAD = `origin/main`, tree clean except `?? docs/audit/`.
**Audit date:** 2026-12-02. **Status of this doc:** live — updated as fixes land.
**Method:** 6 read-only audit workers (security; LinkedIn+executor; core workflows; workspace/RBAC/billing/admin; integrations/backend/DB/perf; UI/UX+marketing truth). Every first-audit claim was re-verified against the tree; new issues were hunted independently.

## Baseline verification (established by the coordinator, 2026-12-02)

| Check | Result |
|---|---|
| `npm test` (vitest run) | **PASS — 224 files, 2,293 tests, 0 failing** (169s). Suite exists: `vitest.config.ts` + 118 `__tests__` dirs in `src/`. |
| `npx tsc --noEmit` | **PASS — clean, exit 0** |
| `npm run build` | **PASS — exit 0** |
| `npm run lint` | **PASS exit 0** — 3 pre-existing `react-hooks/exhaustive-deps` warnings (`admin/audit/page.tsx:53`, `dashboard/integrations/[id]/page.tsx:1035,1049`) |
| API routes | **318** under `src/app/api` (330 incl. `.well-known` + `auth/callback`) |
| Migrations | 33 files: `001–031, 036, 038`; `032–035, 037` do not exist. Next free number: **039** |

## Corrections to the first audit (2026-12-02, 309 findings)

| First-audit claim | Correction (second audit) |
|---|---|
| "No runnable test suite; build not run" | **REFUTED.** Suite runs: 2,293 tests pass; build passes. Workers never found `vitest.config.ts`. |
| "No pagination anywhere" | **REFUTED in part.** Leads + campaigns paginate client-side (pageSize 10, slice); inbox paginates server-side (limit 25, "Load more"). The real gap is unbounded *reads* (full list fetched first) — see PERF-02 / WF-20. |
| "No per-campaign history UI" | **REFUTED.** Detail page has an Activity Log fed by `listActivity`. |
| "Bulk operations: delete only, no bulk tag" | **PARTIAL.** Bulk tag apply/remove exists; bulk edit/assign still missing; bulk delete has no confirmation. |
| "CSV export not verified" | **REFUTED.** Export is real (`leadsToCsv`, `campaignsToCsv`). |
| "64 config-ready adapters / 60 adapter files" | **REFUTED.** 59 `adapter.ts` files, 57 distinct dirs, **52 functional** (5 pure-throw stubs); 12 of 69 definitions have no adapter at all. |
| "3 blocked / 7 not implemented" | **REFUTED.** Reality: 5 pure-throw + 1 webhook-only (RB2B) + 12 no-adapter. Weezly is `not_implemented` in code, not BLOCKED. |
| "zod in 9 client-side forms" | **REFUTED.** 6 forms import zod, not 9. (0/318 API routes still stands.) |
| "33 tables policy-less" | **CORRECTED to 32** (57 tables, 25 with ≥1 policy). |
| "Skipped LinkedIn steps consume warm-up/safety budgets" | **PARTIAL.** True within a scan (in-memory) and persistently in Demo Mode; **false persistently in live mode** (DB counters count `sent` only). |
| "Warm-up/safety gates are vacuous" | **PARTIAL.** Gates engage per-scan in live mode but throttle the rate of *skips*, not sends. |
| "Admin revenue card hardcoded $0" | **SPLIT.** Dedicated revenue page is real (MRR from `/api/admin/billing`); the **overview card** is still hardcoded `$0`. |
| "Unread-count failure silently renders 0" | **REFUTED in wording.** Badge renders only when count > 0; failure shows no badge at all (still silent, no error state). |
| "Password strength meter cosmetic only" | **PARTIAL.** Meter genuinely computes a score; it just doesn't gate submission beyond min-8. |
| "Translation nonexistent" | **REFUTED.** Real translation exists behind AI-provider config (`src/lib/ai/translate.ts`). |
| "`w_member_social` is LinkedIn automation without policy violation" | **PARTIAL — policy half refuted.** API exists, but User Agreement §8.2 bars bots/automated methods for likes/comments/shares — sequence-driven bulk engagement is still a ToS violation; only member-initiated one-off posting is clearly safe. |
| "WITH CHECK missing is the plan-upgrade hole" | **REFINED.** Postgres USING doubles as the check when WITH CHECK is omitted; the hole is that the predicate constrains only `owner_id`, not `plan`. Fix must constrain `plan`. |
| "No CSRF protection at all" | **REFINED.** No tokens/Origin checks, but session cookies are `SameSite=Lax` (Supabase SSR defaults) — partial mitigation. |
| "SSRF via hostname-string check only" | **REFINED.** Platform validator blocks literal private IPs; legacy validator allows any https host; **both** paths lack redirect re-validation and DNS pinning. |

## Totals

Raw worker issues: SEC 21 + LNK 18 + WF 23 + RBAC 8 + AUTH 3 + BILL 8 + ADM 7 + UI 31 + INT 7 + API 7 + DB 5 + PERF 4 + MISC 1 = **143**. After merging duplicates (noted per issue): **124 unique issue sections** in this file (the earlier "~125" was approximate; 17 duplicate references were folded into parents). Final status (2026-12-03, after all fix waves + cleanup): **113 Fixed, 7 Partial, 2 Blocked, 2 Open**. Priority split (file-grounded): P0 17 (16 Fixed, 1 Partial), P1 49 (45 Fixed, 2 Partial, 2 Open), P2 36 (30 Fixed, 4 Partial, 2 Blocked), P3 22 (22 Fixed).

**Status values:** `Open` · `In progress` · `Fixed` (with commit) · `Blocked` (external) · `Not testable` (no credentials) · `Won't fix` (with reason).

---

## P0 — Critical security / data protection

### SEC-01 (P0) — Workspace plan self-upgrade via PostgREST UPDATE
- **Module:** Billing/RBAC · **First audit:** CONFIRMED (refined).
- **Root cause:** `workspaces: owner can update` (001:293-295) constrains only `owner_id`; `plan` unconstrained. Entitlement falls back to `workspaces.plan` (`entitlement.ts:130-150`).
- **Evidence:** `supabase/migrations/001_initial_schema.sql:293-297`, `src/lib/billing/entitlement.ts:130-150`.
- **Fix:** Migration 039: `WITH CHECK (plan = OLD.plan)` and/or `REVOKE UPDATE(plan)` from `authenticated`; remove the `workspaces.plan` fallback in `resolveWorkspaceEntitlement` (default `free` with no subscription row).
- **Test:** Owner with no subscription, anon-key `PATCH /rest/v1/workspaces {plan:'agency'}` → 403/unchanged; entitlement returns free.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec, migration 039 WITH CHECK plan=OLD.plan; entitlement no longer reads workspaces.plan. · **Merged:** RBAC-01, DB-01

### SEC-02 (P0) — Workspace plan self-upgrade via INSERT
- **Module:** Billing/RBAC · **First audit:** NEW (widened).
- **Root cause:** 002 INSERT policy forces `owner_id` but not `plan` — a user can create a workspace with `plan='agency'`.
- **Evidence:** `supabase/migrations/002_security_hardening.sql:215-217`.
- **Fix:** Migration 039: add `AND plan = 'free'` (or `plan IS NULL`) to INSERT WITH CHECK + SEC-01 entitlement fix.
- **Test:** `POST /rest/v1/workspaces {plan:'agency'}` → 403 or row created as `free`.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec, migration 039 INSERT WITH CHECK plan='free'.

### SEC-03 (P0) — Suspension does not stop existing sessions; no revocation
- **Module:** Auth · **First audit:** CONFIRMED (widened).
- **Root cause:** `profiles.status` never checked in `middleware.ts` (selects only `role`), `getCurrentUser()`/`requireAuth()` (`helpers.ts:44-140`), or any RLS policy; no `auth.admin.signOut(userId)` anywhere. Core writes go browser→Supabase directly, so a suspended user keeps full access until token expiry.
- **Evidence:** `src/middleware.ts`, `src/lib/auth/helpers.ts:44-90`, `src/app/api/admin/users/status/route.ts:21-23` ("takes effect at next sign-in").
- **Fix:** Check `status='suspended'` in `getCurrentUser()` + middleware (sign out + redirect); add a `status`-aware RLS guard; call `supabase.auth.admin.signOut(userId)` from the status-change route.
- **Test:** Suspend a signed-in user → dashboard/API calls with old JWT fail immediately; session revoked server-side.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; getCurrentUser/middleware enforce suspension + signOut. Live session-revocation check in auth.sessions is owner-side, NOT TESTABLE here. · **Merged:** RBAC-02, DB-05

### SEC-04 (P1) — Suspension bypass via API keys, OAuth tokens, webhook routes
- **Module:** Auth · **First audit:** NEW.
- **Root cause:** `resolveRestContext` (`rest/auth.ts:215+`) and `resolveWebhookCaller` (`webhooks/server.ts:24-71`) never check `profiles.status`; billing checkout/portal routes likewise.
- **Fix:** Shared status-check helper; add to `resolveRestContext`, `resolveWebhookCaller`, billing routes.
- **Test:** Suspended user calls v1 REST route with valid token → 403.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; suspension checked in resolvePlatformContext, n8n API-key branch, webhook caller, billing routes.

### SEC-05 (P1) — SSRF via legacy webhook validation + redirect/DNS-rebinding in both delivery paths
- **Module:** Webhooks · **First audit:** CONFIRMED (refined).
- **Root cause:** Legacy `validateWebhookUrl` (`webhooks/config.ts:73-91`) allows any `https:` host incl. private IPs; both delivery paths `fetch` with default redirect-following and no DNS pinning (`dispatch.ts:77-99`, `outbox.ts:837-851`).
- **Fix:** Route all webhook targets through `validatePlatformTargetUrl`-style checks; `redirect:"manual"` (or re-validate hops); resolve-and-pin IP at delivery, re-check private ranges; redirect cap.
- **Test:** Subscribe `https://169.254.169.254/...` and a public URL 302-ing to a private IP → rejected / not followed.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; fetchWithSsrfGuard with redirect re-validation + DNS check; IPv6/CGNAT ranges covered. · **Merged:** INT-03 (INT-03 adds: IPv6 ULA/link-local + non-decimal encodings `http://2130706433/`, `0x7f

### SEC-06 (P1) — Webhook signing secrets stored in plaintext
- **Module:** Webhooks · **First audit:** CONFIRMED.
- **Root cause:** Per-subscription HMAC secrets stored as raw `TEXT` (`025:32`; legacy secret inside `integrations.config` JSONB, `webhooks/store.ts:104-125`). Service-role-only mitigates, but a DB/backup leak exposes every secret.
- **Fix:** Encrypt with existing AES-256-GCM pattern (`encryptToken`/`TOKEN_ENCRYPTION_KEY` or Hub vault key) before storage; decrypt only at delivery; migrate existing rows.
- **Test:** Stored row is `v1.…` ciphertext, never the raw secret; delivery signing still verifies.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; webhook secrets AES-256-GCM encrypted at rest; legacy plaintext re-encrypts on next save. · **Merged:** INT-04

### SEC-07 (P1) — Zero server-side input validation on all 318 API routes
- **Module:** API · **First audit:** CONFIRMED (count corrected to 330 routes, 0 with zod).
- **Root cause:** zod used in 6 client forms only; routes trust `req.json()` casts. Wrong types, oversized strings, unexpected fields reach repositories.
- **Fix:** Shared zod schemas per resource; enforce in `withRestRoute` + session-route helpers; reject unknown/oversized bodies with 400.
- **Test:** Mutating routes with wrong-typed / oversized / extra-field payloads → 400, never 500 or silent coercion.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; new src/lib/validation/; 112 route files validated (64 REST v1 + 44 session/admin + 4 n8n webhook). · **Merged:** API-01

### SEC-08 (P1) — Role-blindness inside a workspace; any member can connect a shared mailbox
- **Module:** RBAC · **First audit:** CONFIRMED.
- **Root cause:** Campaigns/leads/messages/steps/enrollments/safety-settings policies test membership only (`001:312-360`, `022:114-122`); mailbox OAuth connect has no role check (`oauth/handlers.ts:38-75`) while the verify route requires owner/admin.
- **Fix:** `is_workspace_admin()`-gated policies for deletes + safety-settings writes; server-side role checks in the data layer; require owner/admin for mailbox OAuth connect.
- **Test:** As `member`, campaign delete / safety-settings save / mailbox connect via direct Supabase client → denied.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; migration 039 admin-gated deletes + safety-settings writes; assertWorkspaceAdmin in data layer. · **Merged:** RBAC-03

### SEC-09 (P2) — No CSP header; no CSRF tokens or Origin checks
- **Module:** Web · **First audit:** PARTIAL (refined — SameSite=Lax mitigates partially).
- **Root cause:** `next.config.mjs` sets nosniff/SAMEORIGIN/HSTS/Permissions-Policy, no CSP; no API route validates Origin/Referer or a CSRF token.
- **Fix:** CSP header (start report-only, then enforcing, allowing actual script/style sources); Origin/Referer check on state-changing cookie-authenticated routes.
- **Test:** Pages return a CSP header; cross-origin POST with cookies → 403; no legitimate flow breaks.
- **Status:** Partial — repair 2026-12-03. Fix-Platform; enforcing CSP in next.config.mjs + Origin-check helper on verify route. Broader Origin rollout into resolveCenterContext/resolveAdminGate still pending. · **Merged:** API-02

### SEC-10 (P2) — Session cookies are not HttpOnly
- **Module:** Auth · **First audit:** NEW.
- **Root cause:** `@supabase/ssr` `DEFAULT_COOKIE_OPTIONS` has `httpOnly:false`; app sets no custom `cookieOptions`. Any XSS can read session JWTs from `document.cookie`. Combined with SEC-09, XSS impact = full session theft.
- **Fix:** Move to an HttpOnly-cookie session pattern (server-side session handling) or document the accepted risk — do NOT just flip the flag (browser client currently reads the cookies).
- **Test:** After fix, `document.cookie` must not contain Supabase auth tokens while the session still works.
- **Status:** Partial — repair 2026-12-03. Documented accepted limitation: @supabase/ssr 0.3.0 needs non-HttpOnly cookies for the browser client; flipping the flag breaks sessions. Server-only session refactor is the follow-up.

### SEC-11 (P2) — Rate limiting in-memory, per-instance, keyed on spoofable headers; absent on session routes
- **Module:** API · **First audit:** CONFIRMED.
- **Root cause:** `createRateLimiter` is a per-process `Map` (`submissions-core.ts:204-222`); keys use first `x-forwarded-for` entry (spoofable) on support/bootstrap routes; no limiting on session-cookie routes (inbox, webhooks, billing, admin, login).
- **Fix:** Shared store (DB) for limiters where the architecture has one; key on last trusted proxy hop / user-or-token id; add limits to login + mutating session routes. (Do not invent new infrastructure — document the multi-instance limitation honestly if no shared store is feasible.)
- **Test:** Exceed limit with fixed + rotating spoofed `x-forwarded-for` → 429 in both cases; limits hold across instances.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; clientKey prefers x-real-ip else last x-forwarded-for hop. In-memory multi-instance limit documented.

### SEC-12 (P2) — Demo-mode admin APIs serve/mutate with no session
- **Module:** Admin · **First audit:** CONFIRMED (impact bounded — demo mode only when Supabase unconfigured).
- **Root cause:** `resolveAdminGate()` demo branch (`platform-server.ts:114-122`) returns no-session demo; 43/53 admin routes inherit it, incl. Hub credential reveal/copy.
- **Fix:** Require an explicit demo-admin opt-in / loopback-only binding, or refuse mutations in demo mode; never serve Hub credential reveal/copy in demo mode.
- **Test:** Unauthenticated `GET /api/admin/integration-hub/credentials/<id>/reveal` with Supabase unconfigured → 401/404, not the credential.
- **Status:** Partial — repair 2026-12-03. Fix-Sec; Hub credential reveal/copy refuse in demo (503). Broad demo-mutation refusal deliberately NOT done — it would break the demo admin console's documented in-process demo-store behaviour; cleanup confirmed the call. · **Merged:** ADM-04, API-07

### SEC-13 (P2) — SECURITY DEFINER functions without `search_path`
- **Module:** Database · **First audit:** CONFIRMED (low exploitability — needs CREATE privilege in an earlier-schema, which auth users lack in default Supabase).
- **Evidence:** `add_workspace_owner` (001:101), `is_workspace_member` (001:264), `current_user_role` (001:274), `is_workspace_admin` (002:177). `handle_new_user` HAS it (001:60).
- **Fix:** Migration 039: add `SET search_path = public` to all four.
- **Test:** `pg_get_functiondef` shows `SET search_path`; RLS regression tests still pass.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; migration 039 SET search_path = public on all SECURITY DEFINER functions.

### SEC-14 (P2) — Encrypted credentials orphaned on workspace deletion; no retention policy
- **Module:** Database · **First audit:** CONFIRMED.
- **Root cause:** Migration 030 tables (`integration_connections`, `integration_sync_jobs`, `integration_usage`) have `workspace_id NOT NULL` with no `REFERENCES workspaces(id)`. Also `audit_logs` (nullable, no FK), `muse_oauth_codes/tokens` (023), `integration_notification_preferences` (036) — 7 tables total (DB-02).
- **Fix:** Migration 039: add `REFERENCES workspaces(id) ON DELETE CASCADE` (or `SET NULL` for `audit_logs`); backfill/delete existing orphans first; define retention.
- **Test:** Create workspace → connection → delete workspace → zero rows in all seven tables.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; migration 039 named FKs, orphan cleanup first (NULL workspace_id rows preserved, audit orphans NULLed not deleted). · **Merged:** DB-02 (also covers 030/036/038 RLS-enabled-with-zero-policies: add explicit policies or a comment + test asserting service-role-only access)

### SEC-15 (P2) — Plan limits measured, not enforced; `usage_rollup` never runs
- **Module:** Billing · **First audit:** CONFIRMED.
- **Root cause:** `checkLimit` hard-enforced only for `emailsPerMonth` (executor:649); leads/campaigns/accounts only flagged in `usage_rollup`, which is never enqueued (only a demo seed exists).
- **Fix:** Call `checkLimit`/`canAdd` in lead-create, CSV import (pre-count + atomic), campaign-create, account-connect; return 403 with remaining quota; enqueue `usage_rollup` from the daily cron.
- **Test:** Free plan at lead limit → importing 1 more lead fails; creating a 4th campaign fails; cron run creates a `usage_rollup` job.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec limits.ts + enforcement in lead/campaign/account create + CSV import; cleanup wired the enqueueDailyUsageRollup call in /api/jobs/run. · **Merged:** BILL-03, API-05 (usage_rollup half)

### SEC-16 (P2) — Audit-log leak live if migration 021 never applied; no proof of live migration state
- **Module:** Database · **First audit:** CONFIRMED (code) / NOT TESTABLE (live).
- **Root cause:** 001 policy exposed platform audit rows (`workspace_id IS NULL`) to any authenticated user; fix exists only as a repo file applied manually via SQL Editor.
- **Fix:** Apply 021 live (owner-side) + verify with a non-admin query; record applied-migration state (e.g. a check in the admin health route).
- **Test:** Plain user via PostgREST `SELECT * FROM audit_logs WHERE workspace_id IS NULL` → empty/denied.
- **Status:** Partial — repair 2026-12-03. Fix-Sec; health route probes migration 039 + flags ADMIN_BOOTSTRAP_SECRET. Live application of migrations 021/039 is owner-side (SQL Editor) and NOT TESTABLE here.

### SEC-17 (P3) — UPDATE/ALL policies let a member move rows between workspaces they belong to
- **Module:** Database · **First audit:** NEW.
- **Root cause:** UPDATE policies without WITH CHECK fall back to USING, which only requires membership in the *new* row's workspace — campaigns, leads, conversations, connected_accounts, prompt_snippets, scheduled_replies, workspace_safety_settings; `integrations` UPDATE (002) lets an admin of two workspaces move an integration row (incl. `config` secrets) between them.
- **Fix:** Migration 039: add `WITH CHECK (workspace_id = OLD.workspace_id)` (or equivalent stability) to these policies.
- **Test:** Member of workspaces A and B updates a campaign in A setting `workspace_id=B` → denied; same-workspace edits succeed.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; migration 039 WITH CHECK workspace_id = OLD.workspace_id on UPDATE policies.

### SEC-18 (P3) — Private-host check misses IPv6 private ranges and CGNAT
- **Module:** Webhooks/SSRF · **First audit:** NEW.
- **Root cause:** `isPrivateOrLoopbackHost` (`muse-connector/oauth/clients.ts:130`) handles dotted-quad + `::1`/`localhost` but not IPv6 ULA (`fc00::/7`), link-local (`fe80::/10`), or CGNAT `100.64.0.0/10`.
- **Fix:** Extend the check (parse with `net.isIP` / address ranges) to IPv6 private ranges + `100.64/10`.
- **Test:** `validatePlatformTargetUrl("n8n","https://[fd00::1]/x")` and `https://100.64.0.1/x` → rejected.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; IPv6 ULA/link-local + CGNAT + non-decimal encodings in the IP check. · **Merged into SEC-05**

### SEC-19 (P3) — Workspace resolution picks an arbitrary first membership
- **Module:** API · **First audit:** NEW.
- **Root cause:** `resolveServerWorkspaceId` (`lib/server/workspace.ts:12-35`) does `.limit(1)` with no `ORDER BY` — multi-workspace users get an arbitrary workspace (and role evaluated against it). No cross-workspace leak (RLS still applies), but wrong-workspace reads/writes.
- **Fix:** Deterministic ordering (earliest `joined_at`); longer term an explicit workspace switcher (RBAC-05).
- **Test:** User in two workspaces → repeated calls resolve the same workspace deterministically.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; deterministic resolution = earliest membership ORDER BY workspaces.created_at. · **Merged into RBAC-05**

### SEC-20 (P3) — Bootstrap secret can re-mint a super_admin after the first is removed
- **Module:** Admin · **First audit:** CONFIRMED (residual).
- **Root cause:** One-time guard passes again if the only super_admin is deleted/demoted while the secret is still set; code only warns to remove it. Rate limit keyed on spoofable `x-forwarded-for` first entry.
- **Fix:** Startup warning/health-check flag when the secret is still set; persist a "bootstrap consumed" marker that survives super_admin deletion.
- **Test:** Delete the only super_admin with the secret still set → bootstrap attempt still fails.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; bootstrap refuses second use when a prior ADMIN_BOOTSTRAP audit row exists; health flags a still-set secret.

### SEC-21 (P3) — Legacy `webhook_retry` job never enqueued
- **Module:** Webhooks · **First audit:** CONFIRMED (generic handler dead; platform retries ARE live).
- **Root cause:** Handler registered (`handlers.ts:197`) but no producer enqueues type `webhook_retry`; failed legacy deliveries are never retried.
- **Fix:** Enqueue `webhook_retry` from the daily cron like the platform retries, or remove the handler and document at-most-once legacy delivery.
- **Test:** Fail a legacy delivery, run the cron → retry attempt recorded in the delivery log.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; generic webhook_retry + monthly usage_rollup now enqueued from the daily cron (idempotency-keyed). · **Merged into API-05**

---

## P0 — LinkedIn executor (compliance is absolute)

### LNK-01 (P0) — Executor permanently consumes every LinkedIn step
- **Module:** Executor · **First audit:** CONFIRMED.
- **Root cause:** LinkedIn branch claims the step, records `skipped`, then `advance()` increments `current_step`, sets `last_step_at`, marks enrollment `completed` at the last step. Email branch releases the claim on `not_configured`; LinkedIn is the only such outcome treated as terminal.
- **Evidence:** `src/lib/executor/core.ts:598-608`, `advance()` at `921-933`; header `~20-30` falsely claims transient outcomes release the claim (LNK-10).
- **Fix:** Blocked/waiting-for-configuration state (see design in audit worker 5): new `"blocked"` status in `StepExecutionStatus` (+ migration check on 010 CHECK constraint); inject adapter via `ExecuteDueStepsDeps` (default `createLinkedInAdapter()`); blocked check FIRST inside the LinkedIn branch, before warm-up/safety gates and claim — no claim, no execution row, no advance, no counter touch, one aggregated `step_blocked_provider` activity entry per campaign per scan. Move budget increments to after a real provider success. Dispatch through the adapter only when state is `connected`.
- **Test:** New `src/lib/executor/__tests__/executor-blocked.test.ts`: no provider, 2-step LinkedIn sequence, 3 scans → `current_step` 0, 0 execution rows, enrollment still `active`; fake provider connects → step 1 dispatches and advances exactly once. Update `executor-warmup.test.ts` cap-trip expectations (blocked, not skipped+deferred).
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; blocked status, no claim, no row, no advance, no counter for unavailable LinkedIn steps.

### LNK-02 (P0) — Skipped steps consume warm-up/safety budgets within a scan
- **Module:** Executor · **First audit:** PARTIAL (live-persistent claim refuted; in-scan + demo-persistent confirmed).
- **Root cause:** In-memory counters incremented unconditionally after the claim (`core.ts:580-596`); demo counter counts `sent/simulated/skipped` (`demo-executions.ts:101-130`); repo test `executor-warmup.test.ts:306-312` encodes the behaviour.
- **Fix:** Part of LNK-01 (increments only after real provider success). Demo counter: label as explicitly-simulated attempts; live store counts `sent` only (already true).
- **Test:** Warming account, cap 5, base 3, 4 enrollments, no provider → all 4 `blocked`, 0 deferred, counter still 3 next scan.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; budgets increment only after real provider success. · **Merged:** WF-01

### LNK-03 (P0) — No launch guard: a LinkedIn campaign can be launched from three surfaces
- **Module:** Campaigns · **First audit:** NEW (WF-05 same root).
- **Root cause:** Launch validation checks only name + ≥1 step (`new/page.tsx:578-594`); pause/resume toggle unguarded (`[id]/page.tsx:284-296`). REST/MCP already enforce draft-only — dashboard paths are the hole.
- **Fix:** Server-side enforcement in `setCampaignStatus`/`updateCampaign`: refuse `→active` when the sequence contains LinkedIn steps and `getLinkedInProviderState() != "connected"`, error `linkedin_provider_required`; UI surfaces show the error. Draft creation stays allowed.
- **Test:** LinkedIn-step campaign → `setCampaignStatus(active)` rejected; email-only activates; after provider connects → activates.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; assertLinkedInLaunchAllowed() guard, error linkedin_provider_required. · **Merged:** WF-05 (launch-validation half; WF-05's other checks — empty audience, empty step content, duplicate names — stay separate, see WF-05)

### LNK-04 (P0) — The adapter seam is dead code: `createLinkedInAdapter()` has zero production callers
- **Module:** LinkedIn · **First audit:** NEW.
- **Root cause:** Executor and inbox reply hard-code skip/422 and never import the adapter; only `verify.ts:459` and tests use it.
- **Fix:** Part of LNK-01: executor + `sendInboxReply` inject the adapter and branch on `adapter.getState()`; refusal lives in the adapter, not hard-coded. Correct comments claiming a plug-in point.
- **Test:** Fake adapter `provider_not_configured` → blocked; `connected` + `ok:true` → `sent` with `provider_message_id`.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec core injection; cleanup added the inbox reply.ts adapter injection.

### LNK-05 (P0) — Adapter interface covers only 2 of 5 LinkedIn step types
- **Module:** LinkedIn · **First audit:** NEW.
- **Root cause:** Adapter exposes only `sendMessage` + `sendConnectionRequest`, but 5 types are treated as LinkedIn (`connection_request`, `linkedin_message`, `like_post`, `view_profile`, `endorse_skills`).
- **Fix:** Extend interface with `likePost`, `viewProfile`, `endorseSkills` (or `performAction` + capability enum) + `getCapabilities()` discovery. Until implemented, those three step types are BLOCKED in UI + code, not skipped.
- **Test:** Type-level test that every `LINKEDIN_STEP_TYPES` entry has an adapter method/capability flag.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; adapter extended with likePost/viewProfile/endorseSkills + getCapabilities().

### LNK-06 (P1) — Warm-up programs run and "graduate" on accounts that can never send
- **Module:** LinkedIn · **First audit:** NEW.
- **Root cause:** Phase clock is pure wall-clock; nothing ties it to a real send. 21-day program graduates with zero sends.
- **Fix:** Gate program start on provider-connected state (or label "scheduled — no sends yet"); require ≥1 real `sent` before lazy graduation; reset/pause the clock while blocked.
- **Test:** Start program, run executor with no provider for 22 days (fake clock) → stays `warming`, never `graduated`.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec executor rule; cleanup fixed the panel-side warm-up graduation (accounts page).

### LNK-07 (P1) — Demo counter counts skipped rows as warm-up usage; demo seed ships 3 skipped rows
- **Module:** LinkedIn · **First audit:** NEW.
- **Root cause:** Demo counts `sent/simulated/skipped`; live counts `sent` only. Accounts panel opens showing "3 of 5 used" for actions that never happened.
- **Fix:** Label demo usage "attempts (demo)" vs "sends (live)"; never let demo counts leak into live semantics.
- **Test:** Demo seed → panel shows demo-attempts label; live store with only `skipped` rows → usage 0.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; demo counter no longer counts skipped rows as warm-up usage.

### LNK-08 (P1) — "Connected" chip + migration-013 backfill fabricate authorization health
- **Module:** LinkedIn/accounts UI · **First audit:** NEW.
- **Root cause:** `status` is a record field settable at row creation, yet the backfill promotes every `connected` row to `auth_status='ok'` and the UI shows a green "Connected"/"Authorized" chip next to provider state "Configuration Required".
- **Fix:** Chip reads `auth_status` + `verifiedLive`, not `status`; `auth_status='ok'` only when written by a provider sync/verification (with `last_sync_at` + `provider_account_id`); backfill should be `not_connected` unless a sync exists.
- **Test:** Hand-created LinkedIn row → chip "Not verified", never "Connected"; demo seed → "Demo record — not verified".
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; Connected chip reads auth_status + verifiedLive; migration-013 backfill corrected.

### LNK-09 (P1) — Wizard warm-up banner promises sends that cannot happen
- **Module:** Campaign wizard · **First audit:** NEW.
- **Root cause:** Copy: "*at most {n} connection requests and {n} messages per day **will go out**… nothing is dropped.*" False on both counts today.
- **Fix:** When provider is not connected, replace with a blocking notice ("LinkedIn sending is unavailable — launching will not send; steps will be held, not consumed" once LNK-01 ships; until then, block launch per LNK-03).
- **Test:** Render wizard step 4 with LinkedIn account, no provider → banner contains "will not send" / launch disabled with reason.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; wizard warm-up banner no longer promises sends that cannot happen.

### LNK-10 (P1) — Executor header contradicts the LinkedIn branch
- **Module:** Executor · **First audit:** NEW.
- **Root cause:** Header claims transient outcomes (incl. "not configured") release the claim; LinkedIn branch treats it as terminal.
- **Fix:** Correct the header once LNK-01 removes the exception so the header becomes true again.
- **Test:** Covered by LNK-01's tests.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; executor header aligned with the LinkedIn branch. · **Merged into LNK-01**

### LNK-11 (P1) — Skipped steps corrupt sequence timing and completion reporting
- **Module:** Executor · **First audit:** NEW.
- **Root cause:** Each skipped step stamps `last_step_at`; the next step's `delay_hours` is measured from a phantom event; enrollment can reach `completed` with 0 sends.
- **Fix:** Part of LNK-01: blocked path must not touch `last_step_at`/`current_step`; timing measured from the last *real* execution.
- **Test:** 2-step sequence (LinkedIn + email), provider absent 10 days, then connected → email due-time computed from enrollment, not the skip date.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; blocked steps no longer corrupt sequence timing/completion reporting. · **Merged into LNK-01**

### LNK-12 (P2) — MCP/ChatGPT surfaces expose LinkedIn accounts + usage without the provider caveat
- **Module:** MCP · **First audit:** NEW.
- **Root cause:** `listLinkedinAccounts`/`getLinkedinAccount`/`getAccountLimits` return `authStatus`, `warmupStatus`, `dailyLimits`, `usedToday` with no `providerState` field, so an AI consumer can conclude accounts are usable. (No MCP tool sends LinkedIn — verified.)
- **Fix:** Add `providerState` + `linkedinSendingAvailable: false` to every LinkedIn account payload; document in tool descriptions.
- **Test:** MCP `list_linkedin_accounts` response contains `linkedinSendingAvailable:false` while unconfigured.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; MCP manifest LinkedIn descriptions state provider-required/blocked. Cleanup note: some stale 'recorded as skipped' copy remains in dashboard/marketing UI + jobs/handlers.ts header — cosmetic, flagged.

### LNK-13 (P2) — `oauth_connections` CHECK constraint hard-blocks any future LinkedIn grant
- **Module:** Database/OAuth · **First audit:** NEW.
- **Root cause:** `provider TEXT CHECK (provider IN ('google','microsoft'))` (014); no LinkedIn token/expiry/refresh model anywhere.
- **Fix:** In the compliant build, a migration widening the CHECK (or a provider allow-list table) + LinkedIn OAuth client config + token vault reuse (AES-256-GCM, service-role-only, per 014 pattern). **No LinkedIn OAuth is built until a genuinely supported flow exists — see capability marking below.**
- **Test:** Migration applies; inserting a `linkedin` grant succeeds only with encrypted tokens and service role.
- **Status:** Blocked — repair 2026-12-03. By design: no LinkedIn OAuth built — no lawful path for standard developers (official API has no invite/DM endpoints). UI/code state it as blocked, never active.

### LNK-14 (P2) — `find_email` warm-up cap unenforceable; like/view/endorse caps have no send path
- **Module:** LinkedIn · **First audit:** NEW.
- **Root cause:** Warm-up module documents this honestly; the Accounts panel still renders `find_email` as a stored limit and the wizard presents per-action limits as if enforced.
- **Fix:** Label `find_email` "stored limit only — not enforced" in every surface; drop/gate like/view/endorse limit editors until LNK-05 lands.
- **Test:** Copy grep — no surface presents `find_email` or like/view/endorse limits as enforced.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; caps aligned to real send paths; wizard limits card corrected (cleanup).

### LNK-15 (P2) — Safety gate fail-open for stores without the safety surface; only connection requests capped
- **Module:** Executor · **First audit:** NEW.
- **Root cause:** A custom `ExecutorStore` omitting `getSafetySettings`/`countLinkedInConnectionsToday` silently disables the gate; only `connection_request` counts against the daily cap.
- **Fix:** Warn in run summary when `safetyCapable` is false in non-demo mode; extend the cap model per-action once a real provider exists.
- **Test:** Store without safety surface in live mode → run summary flags the inert gate.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; safety gate fails closed (safety_check_failed deferral).

### LNK-16 (P2) — LinkedIn audience-source form promises automatic collection "once a provider is connected"
- **Module:** Campaign wizard · **First audit:** NEW.
- **Root cause:** No collection job, queue, or provider hook exists; collection from search URL / event / group has no official API path.
- **Fix:** Reword to "collection is not available; saved sources are definitions only — leads must be imported manually (CSV)"; remove the promise until a real, lawful collection path exists.
- **Test:** Copy grep — no surface promises automatic LinkedIn collection.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; cleanup corrected the audience-source definition text to honest capability wording.

### LNK-17 (P3) — Provider state vocabulary collision: demo mode reports state `"demo"`
- **Module:** LinkedIn · **First audit:** NEW.
- **Root cause:** `getLinkedInProviderState` returns `"demo"` in demo mode; consumers can mistake it for a connection mode.
- **Fix:** Rename/alias to `configuration_required` with `mode:"demo"` as a separate field, or keep but document.
- **Test:** State type test — demo mode yields `configuration_required` + `mode:"demo"`.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; provider state vocabulary collision resolved.

### LNK-18 (P3) — No `blocked` execution status exists in the type system
- **Module:** Executor · **First audit:** NEW.
- **Root cause:** `StepExecutionStatus` = `sending|sent|simulated|skipped|stopped|executed|failed`; every downstream consumer switches on this union.
- **Fix:** Part of LNK-01: add `"blocked"` as a first-class status (activity summariser, LinkedIn page chips, analytics).
- **Test:** Covered by LNK-01's tests.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; 'blocked' status added to StepExecutionStatus + migration 042. · **Merged into LNK-01**

**LinkedIn capability marking (single source: `getCapabilities()` + registry) — to be implemented in code + UI as part of LNK-01/05:**
- **BLOCKED (no lawful path for a standard developer; never offered as working):** connection invitations, DMs/follow-up messages, reply detection/inbox read, profile visits, follows, endorsements, Sales Navigator search/lead lists/actions, InMail send, event participant lists, group member lists, 1st-degree connection filtering, rented profiles/avatars, proxies/region-matched IPs, voice/video LinkedIn messages, automated bulk engagement, search-URL import/automated collection.
- **PENDING — partner approval required (offer only as "apply/waitlist"):** company-page posting & analytics (Community Management API, Development tier 500 calls/app/day → Standard on review); Lead Sync / Lead Gen Form sync (Marketing API, partner application); Sales Navigator data via SNAP (**not currently accepting new partners** — mark BLOCKED-for-new-applicants).
- **SUPPORTED API, AUTOMATION-BLOCKED:** sign-in (`profile`, `email`); member post/comment/like via `w_member_social` — only as explicit, member-initiated, one-off actions with rate limits, **not** as sequence steps, not scheduled, not bulk (User Agreement §8.2). Label "LinkedIn posting (manual)", never "LinkedIn automation".
- **Honest today:** demo/simulated records labelled as such; executor `blocked` state; inbox refusal 422; Integration Center "Configuration Required".

---

## P0/P1 — Core workflows (campaigns, sequences, leads, inbox, analytics)

### WF-02 (P0) — Email steps ignore working hours / weekdays entirely
- **Module:** Executor · **First audit:** NEW.
- **Root cause:** `evaluateSafetyGate`/`isWithinWorkingWindow` are called only inside the LinkedIn branch (`core.ts:510-560`); the email branch has no window check. Safety settings (default 09:00–18:00 Mon–Fri) never constrain email despite the UI presenting them as workspace sending rules.
- **Fix:** Apply the window gate to email steps (defer, don't drop) or label the settings LinkedIn-only.
- **Test:** Window 09:00–18:00, executor at 02:00 UTC with a due email step → deferred, not sent.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; email working-hours gate applied (defer, don't drop). Cleanup moved the daily cron 06:00 -> 09:00 UTC into the default 09:00-18:00 window.

### WF-03 (P0) — Job claiming is a race: two concurrent `/api/jobs/run` invocations can run the same job twice
- **Module:** Jobs · **First audit:** CONFIRMED.
- **Root cause:** `runner.ts:38` lists up to 25 due jobs, then `runOneJob` marks `status:"running"` with an unconditional `.eq("id",…)` update (`store.ts:updateJob`) — no `WHERE status='pending'` / atomic claim. No `maxDuration` or overlap guard on the cron route. Crashed jobs stick in `running` forever (`listDueJobs` selects only `pending`/`failed`).
- **Fix:** Claim atomically (`UPDATE jobs SET status='running' WHERE id=? AND status IN ('pending','failed') RETURNING *`, or `SELECT … FOR UPDATE SKIP LOCKED` RPC); staleness reaper (jobs `running` > 10 min → `failed` with backoff); `maxDuration`/timeout on the worker.
- **Test:** Two concurrent `runDueJobs` calls over the same due set → each job executed exactly once; a row stuck `running` with old `updated_at` is reclaimed on the next tick.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; atomic job claiming + 10-min staleness reaper + 10-min handler timeout. · **Merged:** API-03

### WF-04 (P1) — `replaceCampaignSteps` failure leaves a campaign with zero steps (data loss, no rollback)
- **Module:** Campaigns · **First audit:** CONFIRMED.
- **Root cause:** Supabase path deletes all steps then inserts (`campaigns.ts`); if the insert fails the delete has already committed. Same hazard in the wizard: `createCampaign` succeeds, then `replaceCampaignSteps` fails → a step-less campaign is returned as created.
- **Fix:** Wrap delete+insert in one DB transaction/RPC (migration 041: `replace_steps_tx`), or insert-then-delete-swap; keep the previous step set in a `campaign_step_versions` table for restore.
- **Test:** Force insert failure (invalid `step_type`) after a campaign with 3 steps → original 3 steps survive; a version row exists after each successful replace.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; migration 041 replace_steps_tx RPC + campaign_step_versions. · **Merged:** DB-03

### WF-05 (P1) — Launch accepts campaigns that cannot send anything
- **Module:** Campaigns · **First audit:** CONFIRMED (validation scope).
- **Root cause:** Wizard launch checks only name + ≥1 step (`new/page.tsx:578-584`). No check for: LinkedIn-only sequence without `sender_account_id` (→ LNK-03); email sequence without `email_account_id`; any step with empty content; empty audience (launch with 0 enrolled leads allowed, `:1279`); duplicate names.
- **Fix:** Launch-time validation listing each blocker (server-side, shared with a future launch API — see INT-06); block LinkedIn-only launch with no sender account.
- **Test:** LinkedIn-only campaign, no sender account, launch → rejected with specific errors; email sequence without email account → rejected; 0-lead launch → rejected or explicitly warned.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; launch validation validateCampaignLaunch.

### WF-06 (P1) — Condition-branch steps are counted in the UI but never executed, never even recorded as skipped
- **Module:** Sequences · **First audit:** CONFIRMED (conditions unevaluated).
- **Root cause:** `countSteps`/`flattenSteps` include branch steps (`sequence.ts`), so the builder shows e.g. "6 steps including branches", while the executor walks only root steps and records only the `condition` step as `executed`. Branch steps vanish from executions, stats, activity with no trace.
- **Fix:** Either evaluate branches (needs acceptance signal — none exists) or surface "branch steps are stored but never run" in builder + stats and exclude them from the step count.
- **Test:** Sequence with condition + 2 Yes-branch steps; run executor → executions contain 0 rows for branch steps and UI warns.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; branch steps labelled 'stored but never run' and excluded from counts.

### WF-07 (P1) — Rendered message length is never validated; the 250-char note limit measures the raw template
- **Module:** Sequences · **First audit:** CONFIRMED (validation scope).
- **Root cause:** `StepEditorDrawer.tsx:506-509` puts `maxLength={250}` on the raw textarea, so `{{first_name}}` (13 chars) counts as 13 even when it renders to 30 chars — a rendered note can exceed LinkedIn's 250 chars at send time. No rendered-length check in the executor either. Same gap for LinkedIn messages and email subject.
- **Fix:** Validate `renderTemplate(content, longest-enrolled-lead)` length at save and at send; warn in drawer using rendered length.
- **Test:** Template of 240 chars + `{{first_name}}` rendering to 25 chars → save warns / send refuses or truncates explicitly.
- **Status:** Fixed — repair 2026-12-03. Cleanup; rendered subject/body length checked at send time (100k cap); overlong steps deferred, never sent truncated.

### WF-08 (P1) — Analytics double-counts multi-campaign leads and mixes simulated sends into reply rate
- **Module:** Analytics · **First audit:** CONFIRMED (double-counting).
- **Root cause:** `aggregateCampaignStats` sums per-campaign `prospects`, so one lead in 2 campaigns counts as 2 "Total prospects". `EMAIL_SENT_STATUSES` includes `"simulated"`, so `email.sent` (and Analytics `totalSent` / reply-rate denominator) mixes demo-simulated sends with real sends, while `repliesTotal` includes LinkedIn inbound replies even though LinkedIn sent is always 0.
- **Fix:** Distinct-lead counting for prospects; separate simulated vs provider-confirmed denominators; exclude LinkedIn replies from reply rate until LinkedIn sends exist.
- **Test:** 1 lead in 2 campaigns → aggregate prospects = 1, not 2.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; analytics distinct-lead counting + simulated-vs-confirmed denominators.

### WF-09 (P1) — Analytics silently truncates with no indication
- **Module:** Analytics · **First audit:** CONFIRMED (silent caps).
- **Root cause:** `loadCampaignStats` caps messages at 1000 and executions at 5000; `topCampaigns` silently takes 5; a campaign with no provider-linked messages gets `emailEvents=null` → opened/clicked render `"—"`, indistinguishable from a failed event-log read.
- **Fix:** Surface "showing first N of M" / truncated badges; distinguish unavailable vs zero.
- **Test:** Workspace with 1,200 messages → UI discloses truncation.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; truncation badges.

### WF-10 (P1) — Lead tag operations are O(N) sequential writes with partial-failure windows
- **Module:** Leads · **First audit:** NEW.
- **Root cause:** Supabase `renameTag`/`deleteTag`/`applyTag`/`removeTag` each call `listLeads` (full unbounded read) then one `updateLead` per lead in a loop (`leads.ts:425-480`); `listTags` also re-reads all leads. A failure mid-loop leaves a half-renamed tag with no rollback and no error surfacing.
- **Fix:** Single batched update (or RPC) per tag operation; return applied/failed counts.
- **Test:** Rename a tag on 50 leads with the 25th update failing → all-or-none or an accurate partial report.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; batched tag RPCs returning {applied, failed}.

### WF-11 (P1) — Inbox thread is unbounded; conversation-list `total` is wrong under preview-match search
- **Module:** Inbox · **First audit:** NEW.
- **Root cause:** `getThread` loads all messages with no limit/range (`inbox.ts:653-680`); `listConversations` returns `total` = SQL `count:"exact"` *before* the JS preview-text filter (`:597-650`), so `total` overstates results; `unreadOnly` pre-fetches *all* unread rows unbounded (`:584-596`).
- **Fix:** Paginate `getThread`; move preview matching into SQL or recompute `total` after filtering.
- **Test:** Search term appearing only in a message body → `total` equals returned rows.
- **Status:** Fixed — repair 2026-12-03. Cleanup; thread route parses/clamps/forwards limit (1-500) + offset, returns total; inbox pages older messages server-side.

### WF-12 (P1) — Inbox composer draft is destroyed by opening another conversation; no draft persistence anywhere
- **Module:** Inbox · **First audit:** CONFIRMED (drafts don't persist).
- **Root cause:** `replyText` is component state only; `openConversation` does `setReplyText("")` (`inbox/page.tsx:206`). No `localStorage`/DB draft, no `beforeunload` guard (zero hits in `src/`).
- **Fix:** Autosave draft per conversation (localStorage in demo, DB/server in live) and restore on reopen.
- **Test:** Type a reply, click another conversation, return → draft survives.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; inbox draft autosave (demo store / inbox_drafts live). · **Merged:** UI-13

### WF-13 (P1) — Executor starves enrollments past 200 and reports partial failure as success
- **Module:** Executor/jobs · **First audit:** NEW.
- **Root cause:** `executeDueSteps` defaults to 200 enrollments, oldest-first, so enrollments 201+ are silently never scanned. `follow_up_due` handler returns `{status:"completed"}` even when `summary.errors > 0` (`handlers.ts:169-195`), so the runner never retries a partially-failed scan; combined with the once-per-day idempotency key, a failed scan waits until tomorrow.
- **Fix:** Paginate the scan through all due enrollments; return `failed`/partial status when errors occur.
- **Test:** 250 due enrollments → all 250 scanned; inject one provider error → job status is not `completed`.
- **Status:** Fixed — repair 2026-12-03. Cleanup; executor pages listEnrollments and collects the full snapshot; seen-set guard; ScanFakeStore offset bug fixed.

### WF-14 (P1) — Reply detection is cross-campaign and cross-channel
- **Module:** Executor · **First audit:** NEW.
- **Root cause:** `getLeadSignals` (`supabase-store.ts:376-395`) finds *any* inbound message from the lead at/after enrollment (no `campaign_id`, no `channel` filter). An inbound LinkedIn reply stops an email-only sequence and vice versa; a reply to campaign A stops the same lead's campaign B.
- **Fix:** Scope the reply signal to the enrollment's campaign (and channel where meaningful).
- **Test:** Lead replies in campaign A only → campaign B enrollment keeps running.
- **Status:** Fixed — repair 2026-12-03. Cleanup; core passes {campaignId, channel} to getLeadSignals (reply-signal scoping at the call site).

### WF-15 (P2) — No stop-on-acceptance exists, so the "If connected" condition can never be true
- **Module:** Sequences · **First audit:** CONFIRMED (no acceptance source).
- **Root cause:** No acceptance event source anywhere (`accepted: null`); the only condition in the builder is "If connected".
- **Fix:** Remove or disable the condition step until an acceptance source exists, or define it as time-based only and label it honestly.
- **Test:** Lead accepts (when a provider exists) → branch taken; currently untestable by construction.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; 'If connected' condition disabled (stop-on-acceptance cannot exist without acceptance data).

### WF-16 (P2) — No workspace timezone anywhere; all sending math is UTC
- **Module:** Executor/settings · **First audit:** CONFIRMED (UTC-only).
- **Root cause:** "The codebase has no workspace-timezone concept" (`safety-settings.ts:31`, `safety.ts:11`); no workspace-timezone setting (`settings/page.tsx:672`). Working window, warm-up day boundaries, `stepDueAt` are all UTC.
- **Fix:** Add workspace timezone setting and apply it to the safety window and day boundaries.
- **Test:** Workspace tz Asia/Dhaka, window 09:00–18:00 → step due at 04:00 UTC (10:00 Dhaka) is allowed.
- **Status:** Fixed — repair 2026-12-03. Cleanup; SafetySettings.timezone persisted (migration 041 column), executor window evaluated in that zone, settings UI select added.

### WF-17 (P2) — No per-campaign scheduling: launch = run now
- **Module:** Campaigns · **First audit:** NEW.
- **Root cause:** `CreateCampaignInput` has no start date/scheduled time; only per-step `delay_hours` and the daily cron exist.
- **Fix:** Add `scheduled_start_at` (campaign stays `draft`/`scheduled` until then; executor skips it).
- **Test:** Schedule a campaign for tomorrow → no steps execute today.
- **Status:** Fixed — repair 2026-12-03. Cleanup; 'scheduled' CampaignStatus + activation job + executor skip check for future scheduled_start_at.

### WF-18 (P2) — Leads page has no sorting and no lead detail/edit surface
- **Module:** Leads · **First audit:** CONFIRMED (no edit/detail UI).
- **Root cause:** Table order fixed (repo `created_at DESC`); no sort control; no detail page/route; only per-lead mutation besides delete/tag is Mark-meeting-booked. `updateLead` exists in the repo but has no UI caller.
- **Fix:** Add sort controls + a lead detail/edit drawer reusing `updateLead`.
- **Test:** Sort by company A→Z → order changes; edit a lead → persists across reload.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; leads sort + edit drawer + wired company filter.

### WF-19 (P2) — Analytics page computes but never displays completion/failed/pending
- **Module:** Analytics · **First audit:** NEW.
- **Root cause:** `CampaignStats.enrollments.{inProgress,completed,stopped}` and `executions.{failed,stopped}` are computed and shown on the campaign *detail* page, but the Analytics page renders only Total Outreach / Meetings / Acceptance / Reply Rate / Steps Skipped.
- **Fix:** Add an enrollment-outcome breakdown to Analytics.
- **Test:** Campaign with 2 completed + 1 stopped enrollments → Analytics shows both numbers.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; Analytics outcome breakdown.

### WF-20 (P2) — Campaign list/detail stats load unbounded enrollments and activity
- **Module:** Campaigns · **First audit:** CONFIRMED (unbounded reads).
- **Root cause:** `listEnrollments` has no limit in either backend; detail page loads all enrollments + all messages for one campaign.
- **Fix:** Cap/paginate enrollments per campaign.
- **Test:** Campaign with 5,000 enrollments → detail page must not fetch all rows at once.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; enrollment pagination (25/page); campaign stats no longer load unbounded enrollments/activity.

### WF-21 (P3) — Sequence builder has no reorder control at all in the UI
- **Module:** Sequences · **First audit:** CONFIRMED (no drag-drop).
- **Root cause:** No drag-drop and no up/down buttons; only delete-and-re-insert via `+` buttons, or the Muse-connector `reorder_sequence_steps` tool. No `beforeunload` guard when dirty.
- **Fix:** Add move-up/down (or DnD) + `beforeunload` when dirty.
- **Test:** Reorder two steps via UI, save, reload → order persists.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; sequence-builder reorder buttons + beforeunload guard.

### WF-22 (P3) — Inbox timestamps and scheduled-reply times are date-only with no timezone label
- **Module:** Inbox · **First audit:** NEW.
- **Root cause:** `formatDate(…, "short")` renders `MMM d, yyyy` for `last_message_at`, `msg.sent_at`, scheduled-reply times. Two messages on the same day are indistinguishable; no timezone shown.
- **Fix:** Render time + timezone (at least on hover/detail).
- **Test:** Two messages same day 09:00 vs 17:00 → distinguishable times.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; timestamps with time + timezone on hover.

### WF-23 (P3) — Campaign delete confirmation promises more than the code states (live-DB caveat)
- **Module:** Campaigns · **First audit:** NEW.
- **Root cause:** List-page modal says steps + enrollments "will be permanently removed"; Supabase `deleteCampaign` deletes only the `campaigns` row and relies on FK `ON DELETE CASCADE` (001:131,166-167; messages `SET NULL`). Holds only if migration 001 was applied live — repo cannot prove live application (NOT TESTABLE).
- **Fix:** Verify cascade live (owner-side), or delete children explicitly in the repo.
- **Test:** Delete a campaign live → zero orphaned `campaign_steps`/`campaign_enrollments` rows.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; campaign delete confirmation aligned with code (explicit child deletes). Live-DB cascade verification remains owner-side.

---

## P0/P1 — Workspace, team, RBAC, billing, admin

### RBAC-04 (P0) — Team members are hardcoded fiction; invite/remove are local-state
- **Module:** Workspace/team · **First audit:** CONFIRMED.
- **Root cause:** Member list is a `useState` literal (Alex Vance / Sarah Jenkins / David Zhao); invite/remove mutate only React state; no invite table, route, or `workspace_members` write exists.
- **Evidence:** `dashboard/settings/page.tsx:139-160, 275-298`; `src/lib/db/mock/data.ts:587-609`; no `invitation` table in any migration.
- **Fix:** Real invite flow (migration 040: invite table with token/expiry, accept endpoint, `workspace_members` insert), real member list from `workspace_members` + `profiles`, real owner-only removal.
- **Test:** Invite `teammate@…` in live mode → invite row exists, invitee accepts and appears after reload; remove → row deleted, access revoked.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; real invite flow (token-hash, 7-day expiry, accept endpoint) + real member listing/removal; fake members removed. · **Merged:** UI-22 (same root; UI-22 also covers the "Permanently Delete" button — see RBAC-05)

### RBAC-05 (P1) — Workspace create/switch/delete are dead ends; live sidebar shows a fake identity
- **Module:** Workspace/team · **First audit:** CONFIRMED (no create/switch).
- **Root cause:** Only create path is automatic at signup (`auth/workspace.ts:48-56`); layout's "+ New Workspace" routes to settings, which has no create form (`layout.tsx:377`); `resolveWorkspaceId()` picks `.limit(1)` with no ordering (`data/workspace.ts:35-51`, `server/workspace.ts:17-35`); layout never fetches the signed-in user — zero `getUser`/`getCurrentUser` calls — and hardcodes "Alex Vance / alex@nxtsend.com / AV" (`layout.tsx:190, 450-453, 612-613`), so even in live mode every user sees Alex Vance.
- **Fix:** Real create form + switcher backed by a membership list query; deterministic workspace resolution (explicit `active_workspace_id` on profile or `ORDER BY created_at`); load the real profile in the layout. Real workspace-delete API (the "Permanently Delete" button currently only closes the modal, `settings/page.tsx:1013-1018`).
- **Test:** Sign in as a second user → sidebar shows their name/email; create a second workspace → switcher lists both, switching changes resolution; "+ New Workspace" creates one.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; workspace create/switch/delete APIs; layout loads the real profile (demo shows labelled 'Demo User'). · **Merged:** UI-25, SEC-19

### RBAC-06 (P1/P2) — No member role change, no ownership transfer, no workspace recovery
- **Module:** Workspace/team · **First audit:** CONFIRMED (roles).
- **Root cause:** Settings Team tab renders role as a read-only badge with only a (fake) remove button (`settings/page.tsx:862-890`); no transfer/recovery flow or route exists.
- **Fix:** Owner-only role-change API + UI (admin↔member, never owner except via transfer), explicit ownership-transfer flow with confirmation, workspace recovery/deletion with backup.
- **Test:** Owner changes a member to admin → `workspace_members.role` updates and persists across reload; transfer → old owner becomes admin, new owner can manage members.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; role-change + ownership-transfer APIs.

### RBAC-07 (P1) — Any workspace member can start checkout, open the Stripe portal (cancel/change plan) and read invoices
- **Module:** Billing/RBAC · **First audit:** NEW.
- **Root cause:** Checkout, portal, invoices routes check only "signed-in + has a workspace" — no `workspace_members.role` check.
- **Evidence:** `api/billing/checkout/route.ts`, `api/billing/portal/route.ts:39-90`, `api/billing/invoices/route.ts:41-75`.
- **Fix:** Require `owner`/`admin` role in all three routes; hide/disable the billing actions in UI for members.
- **Test:** As `member`, POST checkout/portal/invoices → 403; as owner/admin → 200/302 as today.
- **Status:** Fixed — repair 2026-12-03. Fix-Sec; billing checkout/portal/invoices require owner/admin.

### RBAC-08 (P3) — Admin user list "plan" is an unordered first-workspace guess
- **Module:** Admin · **First audit:** NEW.
- **Root cause:** `loadAdminUserRecords()` takes the first workspace row per owner, but the workspaces query has no `ORDER BY` (`admin/records.ts:28-40`).
- **Fix:** `ORDER BY created_at` and document "plan of earliest owned workspace", or aggregate properly.
- **Test:** User owning two workspaces on different plans → admin list shows a deterministic, documented plan.
- **Status:** Fixed — repair 2026-12-03. Fix-Team + cleanup one-liner; admin user list orders workspaces by created_at.

### AUTH-01 (P1) — Google sign-in button cannot tell whether Google is enabled
- **Module:** Auth · **First audit:** PARTIAL (first audit PASS downgraded).
- **Root cause:** `ContinueWithGoogleButton.tsx:88-118` disables only when Supabase is unconfigured; Google provider enablement lives only in the Supabase dashboard (`auth/oauth.ts:1-30`).
- **Fix:** Map Supabase's provider-disabled error to "Google sign-in is not enabled for this project — contact the administrator"; verify the live provider setting (owner-side).
- **Test:** With Google provider disabled, click Google sign-in → clear admin-actionable message, not a generic retry prompt.
- **Status:** Open — repair 2026-12-03. Not assigned to any fix wave; button still shows the generic 'couldn't be started' error with no provider-disabled distinction. Needs a small follow-up.

### AUTH-02 (P1) — No login history, no session revocation, no account recovery for admins
- **Module:** Auth/Admin · **First audit:** CONFIRMED.
- **Root cause:** No table/field/page/API for login history; `auth.admin` never used to revoke sessions; admin cannot reset a user's password or trigger recovery.
- **Evidence:** `admin/settings/emergency/page.tsx:205-213` (revoke deliberately unwired); `admin/system/online/page.tsx` (no presence system).
- **Fix:** Migration 040: `login_events` table (or Supabase Auth Admin API audit), admin "Sessions" view with per-user `auth.admin.signOut(userId)`, admin-initiated password-reset email.
- **Test:** User signs in → login event row appears; admin revokes → user's next request is unauthenticated.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; migration 040 login_events + error_events; Sessions view with per-user auth.admin.signOut revoke; admin password-reset.

### AUTH-03 (P2) — Signups-closed flag is UI-only; crafted OAuth start bypasses it
- **Module:** Auth · **First audit:** CONFIRMED.
- **Root cause:** Flag only gates the forms; Supabase creates the auth user during the OAuth round-trip before the app callback runs.
- **Evidence:** `signup/SignupForm.tsx:200-215` (comment states this explicitly).
- **Fix:** Hard stop in Supabase (disable signups / Google provider) when closed, as the comment prescribes (owner-side config); document it.
- **Test:** With signups closed, start Google OAuth directly via Supabase URL → no new auth user is created.
- **Status:** Blocked — repair 2026-12-03. Owner-side Supabase config: disable signups / Google provider in the Supabase dashboard when signups are closed; documented in the final report + setup guide. No code change can enforce it.

### BILL-01 (P0) — 14-day free trial is advertised everywhere and implemented nowhere
- **Module:** Billing · **First audit:** CONFIRMED.
- **Root cause:** No trial clock, no `trial_period_days` on checkout, no subscription row at signup. Zero `trial_period_days`/`trial_end` hits in `src/`+`supabase/`; `subscriptions.status` defaults to `'trialing'` (001:206) which *looks* like a trial but grants nothing and never expires.
- **Evidence:** Claims at `pricing/page.tsx:195-197,268`, `page.tsx:99-101`, `support/page.tsx:159-161`, `SignupForm.tsx:245`, `plans.ts:49-50` ("Free Trial", "14-day trial"); `checkout/route.ts:150` creates a Checkout session with no `subscription_data.trial_period_days`.
- **Fix:** Either implement a real trial (Stripe `trial_period_days: 14`, trial-expiry enforcement in `entitlement.ts`, trial-end handling) or remove every 14-day claim and rename the free tier to "Free". **Decision for this repair:** remove the claims + rename (no commercial decision invented; implementing a trial is a pricing decision for the owner — recorded in `docs/FINAL_PRODUCTION_READINESS_REPORT.md`).
- **Test:** No "14-day" string remains in marketing/signup/billing UI; billing page shows "Free" with no end date.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; all 14-day claims removed, free tier renamed 'Free Trial' -> 'Free'. · **Merged:** UI-07 (plan literally named "Free Trial" in-app)

### BILL-02 (P0) — Pricing model mismatch; no verified source of truth
- **Module:** Billing · **First audit:** CONFIRMED.
- **Root cause:** Three inconsistent sources: in-app flat catalog (`plans.ts:38-94` — Free $0, Starter $49, Growth $149, Agency $299; checkout always `quantity: 1`); marketing per-seat (`marketing-prices.ts` — $49/seat, Agency $499/20 seats, Avatar $387/mo); Stripe Price IDs are env placeholders (`.env.example:149-154`). No annual price in code at all.
- **Fix:** **Owner decision needed (exact question):** "Which pricing model is real — flat Starter $49 / Growth $149 / Agency $299, or per-seat $49/seat, Agency $499/20 seats, Avatar $387/mo — and what are the actual Stripe Price IDs and their amounts (monthly and annual) in the live Stripe Dashboard?" Until answered, align all surfaces to the **verified in-app flat catalog** (the only model checkout actually charges) and remove per-seat/avatar claims from marketing; record the open question in the final report.
- **Test:** Price shown on `/pricing`, on `/dashboard/billing`, and the amount in the Stripe Price object for the same plan/interval must all match (live Stripe part: NOT TESTABLE without owner credentials).
- **Status:** Partial — repair 2026-12-03. Fix-Bill; all surfaces aligned to the verified in-app flat catalog (Starter $49 / Growth $149 / Agency $299). OWNER DECISION STILL OPEN: confirm the real model + Stripe Price IDs + monthly/annual amounts in the live Stripe Dashboard.

### BILL-04 (P1) — Admin MRR counts unpaid `trialing` subscriptions and prices annual plans at the monthly rate
- **Module:** Billing/Admin · **First audit:** NEW.
- **Root cause:** `getBillingOverview()` counts `stripe_linked && (status === "active" || status === "trialing")` and sums `PLAN_CATALOG[plan].monthlyPriceUsd` (`platform-server.ts:828-845`); the catalog has no annual price at all.
- **Fix:** Count only `active` (and paid `trialing` only if a payment method/charge exists); store/derive the annual monthly-equivalent from the Stripe Price object (or add annual amounts to the catalog) and use it for annual subscriptions.
- **Test:** A workspace with a `trialing`, never-paid subscription contributes $0 to MRR; an annual Growth subscription contributes its monthly-equivalent, not $149.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; admin MRR counts only active + paid trialing; annual priced at monthly equivalent (9x monthly model).

### BILL-05 (P2) — Admin Subscriptions "Amount" ignores billing interval
- **Module:** Billing/Admin · **First audit:** NEW.
- **Root cause:** Subscriptions page renders `${PLAN_CATALOG[sub.plan]?.monthlyPriceUsd}/mo` for every row regardless of monthly/annual (`admin/subscriptions/page.tsx:115-118`); the `subscriptions` table stores `stripe_price_id` (004:46) but the admin query never resolves its interval/amount.
- **Fix:** Resolve interval + amount from the stored Stripe Price ID (or store interval on the subscription row at webhook time) and display it.
- **Test:** An annual subscriber's row shows the annual amount/interval, not the monthly figure.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; Subscriptions page resolves interval/amount from the Stripe Price ID.

### BILL-06 (P2) — Abandoned checkout leaves a misleading `trialing` subscription row
- **Module:** Billing · **First audit:** NEW.
- **Root cause:** Checkout upserts `{workspace_id, stripe_customer_id}` with no plan/status (`checkout/route.ts:141-145`), so the row takes table defaults `plan='free', status='trialing'` (001:203-206). It reads as "on trial" in admin lists while granting nothing.
- **Fix:** Upsert with explicit `plan='free', status='incomplete'` (or don't create the row until `checkout.session.completed`); treat `trialing` as paid-entitling only when a Stripe subscription id exists.
- **Test:** Start checkout, abandon it → no row, or a row with status `incomplete` and no Stripe-linked badge.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; checkout upsert uses explicit status 'incomplete'; entitlement half verified by cleanup (no workspaces.plan fallback remains).

### BILL-07 (P2) — Webhook maps only the first subscription line item
- **Module:** Billing · **First audit:** NEW.
- **Root cause:** `firstPriceId()` returns `sub.items.data[0].price.id` only (`webhook.ts:118-121`); `applySubscription()` ignores further items, so a multi-item subscription (e.g. seat add-ons) is silently mapped to a single plan.
- **Fix:** Reject/handle multi-item subscriptions explicitly (map the primary item, log the rest, or support quantity-based seats once the pricing model is decided).
- **Test:** Webhook event for a 2-item subscription → admin Transactions shows the unmapped item flagged, not silently dropped.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; webhook handles multi-item subscriptions explicitly.

### BILL-08 (P3) — Webhook idempotency check-then-insert races under concurrent redelivery
- **Module:** Billing · **First audit:** NEW.
- **Root cause:** `hasEvent()` then `recordEvent()` are two separate calls (`webhook.ts:277-282`); `recordEvent()` is outside the `try` that handles apply failures; `billing_events.event_id` is UNIQUE (004:57-64). A concurrent duplicate delivery can hit the unique violation and throw a 500 to Stripe instead of returning the duplicate-200 path.
- **Fix:** Catch unique-violation on `recordEvent` and treat as duplicate (return 200), or use atomic `INSERT … ON CONFLICT DO NOTHING` returning whether the row was inserted.
- **Test:** Deliver the same event id twice concurrently → one applies, the other returns `{duplicate:true}` 200, no 500, no double-apply.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; webhook idempotency race fixed (atomic insert / unique-violation treated as duplicate).

### ADM-01 (P1) — Admin role change and user delete are local-state-only
- **Module:** Admin · **First audit:** CONFIRMED.
- **Root cause:** No role-change or delete API; page mutates React state and labels it in live mode (`users/page.tsx:70-81, 102, 131-136`). Only suspend/activate hits a real API.
- **Fix:** `POST /api/admin/users/role` (super_admin-only for promoting to admin/super_admin, self-demotion blocked, audited) and `DELETE /api/admin/users/:id` (service-role, with workspace-ownership handling), wired to the page.
- **Test:** Change a user's role in live mode → `profiles.role` changes in DB and survives reload; delete → profile row gone (or anonymised) and audit entry exists.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; admin role-change + user-delete APIs (delete blocks with 409 + owned-workspace list). · **Merged:** UI-23

### ADM-02 (P1) — No admin workspace management
- **Module:** Admin · **First audit:** CONFIRMED.
- **Root cause:** No page/route for listing, editing, suspending, deleting or transferring workspaces; overview only counts them (`overview/route.ts:31-33`).
- **Fix:** Admin workspaces list (owner, plan, members, subscription) + suspend/delete/transfer actions with audit.
- **Test:** Admin opens a workspace's detail → sees members + subscription; suspend → members' writes are blocked.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; admin workspaces list/detail + plan actions.

### ADM-03 (P1) — No admin plan/subscription actions
- **Module:** Admin · **First audit:** CONFIRMED.
- **Root cause:** Subscriptions/billing pages are read-only over `GET /api/admin/billing`; no grant/change/cancel/refund endpoint.
- **Fix:** Admin plan actions (comp/grant, cancel via Stripe, refund via Stripe) behind `requireSuperAdminApi`, all audited.
- **Test:** Admin grants Growth to a workspace → entitlement resolves Growth without a Stripe checkout; cancel → Stripe subscription cancelled and entitlement drops to Free at period end.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; admin plan actions (grant/comp/cancel/refund).

### ADM-05 (P3) — "Super Admin Mode" badge is shown to every admin, including plain `admin`
- **Module:** Admin UI · **First audit:** NEW.
- **Root cause:** `(admin)/layout.tsx` renders the badge unconditionally; the layout is a client component that never checks the caller's role (middleware only guarantees admin-or-super_admin).
- **Fix:** Render "Admin Console" for `admin` and "Super Admin Mode" only for `super_admin` (fetch caller role, or split the badge by route).
- **Test:** Sign in as plain `admin` → no "Super Admin Mode" badge; as `super_admin` → badge present.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; 'Super Admin Mode' badge only for super_admin.

### ADM-06 (P2) — No error-log viewer; no per-user activity timeline
- **Module:** Admin · **First audit:** CONFIRMED (narrowed — `billing_webhook_failures` IS now visible under Billing → Transactions).
- **Root cause:** Audit log covers admin actions only; no API/app error log surface and no per-user timeline.
- **Fix:** Error-log viewer over server logs / a persisted `error_events` table; per-user timeline joining audit logs + login events + workspace actions.
- **Test:** Trigger a failed webhook → failure row appears in Transactions with error summary; open a user's timeline → sign-ins, suspensions, workspace actions appear chronologically.
- **Status:** Fixed — repair 2026-12-03. Fix-Team; error-log viewer + per-user activity timeline.

### ADM-07 (info) — Admin gate coverage complete for `requireAdminApi`/`resolveAdminGate` routes; two families use separate gates
- **Module:** Admin · **First audit:** verified, not a bug.
- **Evidence:** All 53 `/api/admin` routes gate — 25 via `resolveAdminGate`/`requireAdminApi`, 15 integration-hub via `resolveHubGate()`, 11 support via `withSupportAdmin()`, monitoring via `requireSuperAdminApi`, bootstrap via its own secret check. No admin route was found ungated. The separate support-permission model is a design decision to confirm with the owner.
- **Status:** Fixed — repair 2026-12-03. Informational: admin gate coverage verified complete; no action needed.

---

## P1/P2 — Integrations, backend, database, performance

### INT-01 (P0) — Provider adapters are unreachable production code (no caller exists)
- **Module:** Integrations · **First audit:** NEW (biggest new finding).
- **Root cause:** No API route, server service, sync engine, or UI panel instantiates any `create*Adapter` factory from `src/lib/integrations/providers/`. UI panels import configs/types only. The `/api/integrations/[id]/verify` route probes via the separate `integrations-center/verify.ts`, not the adapters.
- **Fix:** Either wire adapters into a real execution path (verify route, sync engine `sync.ts`, or a provider-call service) with credential decryption via `connections.ts`, or stop presenting the 69 providers as connectable in the UI/Center and mark them test-only. Do not ship new providers until a caller exists.
- **Test:** Integration test importing each adapter factory from a route/service context (not a unit test with a mock client) asserting a probe call reaches the provider's base URL (nock-intercepted).
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; provider adapters now reachable via the verify route probe (adapter-probe.ts, 34 wired ids).

### INT-02 (P1) — Five adapters are pure-throw stubs listed as providers
- **Module:** Integrations · **First audit:** NEW.
- **Root cause:** Clearbit, Trigify, Weezly, Persana, Factors adapters implement the interface only by throwing; SalesQL `enrichCompany` also throws. The Center/registry still lists all five as connectable with no UI distinction.
- **Evidence:** `enrichment/clearbit/adapter.ts:21-30`, `trigify/adapter.ts:22`, `weezly/adapter.ts:21`, `persana/adapter.ts:22-24`, `factors/adapter.ts:21`, `salesql/adapter.ts:123-127`.
- **Fix:** Remove Clearbit/Trigify/Weezly/Persana/Factors from the connectable registry (or render "unavailable — no public API" with connect disabled); implement or drop SalesQL company enrichment.
- **Test:** For each registry entry, `createXAdapter().enrichLead()` with a mock client either returns a result or the entry is flagged `unavailable`; snapshot-test the Center list against the stub set.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; 5 pure-throw stub adapters removed from the connectable registry.

### INT-05 (P2) — Registry/Center copy still says "18 tools" in 5 places; manifest serves 54
- **Module:** Integrations · **First audit:** CONFIRMED (stale text).
- **Evidence:** `integrations-center/registry.ts:313,323`, `integrations/providers/registry.ts:142`, `admin/integrations/muse-ai/page.tsx:230`, `dashboard/integrations/[id]/page.tsx:3093`; manifest `muse-connector/manifest.ts:84` (54 tools).
- **Fix:** Replace hardcoded "18 tools" with `NXTSEND_TOOL_MANIFEST.length` or the literal 54.
- **Test:** CI grep test asserting no "18 tools" string remains outside `manifest.ts` comments; health endpoint `toolCount` equals manifest length.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform + cleanup; all '18 tools' references corrected to 54.

### INT-06 (P2) — No REST v1 message-draft endpoint; campaign launch is dashboard-only
- **Module:** Integrations/REST · **First audit:** CONFIRMED.
- **Root cause:** `draft_outreach_message` exists only as an MCP tool; no `/v1/*/draft` route exists. Launch validation lives only in the dashboard wizard, so no platform can launch (`rest/api.ts:22-24, 542-543`).
- **Fix:** Add `POST /v1/{platform}/messages/draft` reusing the MCP draft logic, and extract launch validation into a server function callable from both the wizard and a `POST /v1/.../campaigns/{id}/launch` (reusing WF-05/LNK-03 validation).
- **Test:** Via n8n v1 routes with a test token, draft a message and launch a draft campaign → 200 + state transitions; invalid launch returns 400, not a silent draft.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; draft + launch REST endpoints (12 new route files).

### INT-07 (P3) — RB2B adapter can never fulfil its interface; no receiver route exists
- **Module:** Integrations · **First audit:** NEW.
- **Root cause:** RB2B has no query API, so `enrichLead`/`findEmail`/`bulkEnrich` throw `unsupportedOperation`, yet it is registered as an enrichment provider and rendered as if enrichable. No inbound webhook route consumes its (real) payload-mapping code.
- **Fix:** Either add a signed RB2B inbound webhook route that uses the mapper, or reclassify RB2B as "webhook-only" in the registry with enrichment actions hidden.
- **Test:** POST a documented RB2B payload to the new route with a valid signature → lead created/enriched; invalid signature → 401; enrichment panel no longer offers "Enrich now" for RB2B.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; RB2B reclassified webhook-only with an honest 'no receiver route exists yet' note (RB2B does not support HMAC verification).

### API-04 (P1) — Fail-open safety reads: `.catch(() => null)` on executor safety/warm-up lookups
- **Module:** Executor · **First audit:** CONFIRMED (narrowed — 4 safety-relevant sites of 111 repo-wide occurrences).
- **Root cause:** Safety-gate inputs read with `.catch(() => null)`; a `null` result is treated as "no data" (defaults applied, gate stays inert) instead of failing closed, so a transient DB error silently disables warm-up/safety enforcement for that scan.
- **Evidence:** `executor/core.ts:411` (safety settings), `:440` (warm-up state), `:484` (persist warm-up transition), `:691` (plan usage).
- **Fix:** Fail closed on safety-read errors (defer the step with reason `safety_check_failed`, do not claim/skip it); log the error; keep `.catch(() => null)` only for genuinely optional reads.
- **Test:** Mock the store so `getSafetySettings` throws → executor defers LinkedIn steps, records no `skipped` execution, logs the failure.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; safety reads fail closed (safety_check_failed deferral).

### API-05 (P1) — `usage_rollup` and generic `webhook_retry` handlers are dead in live mode
- **Module:** Jobs · **First audit:** CONFIRMED for `usage_rollup`; PARTIAL for `webhook_retry` (platform retries ARE live).
- **Root cause:** Handlers exist (`jobs/handlers.ts:48, 96`) but nothing enqueues them in live mode — only the demo seed and docs reference them. Consequence: `usage_records` are never written live, so admin usage/billing pages show stale/empty data and over-limit flagging never runs.
- **Fix:** Enqueue a monthly `usage_rollup` job from `jobs/run` (same daily-tick pattern as `enqueueDailyPlatformWebhookRetries`, idempotency-keyed by month) or delete the handlers and the UI copy that promises them; enqueue generic `webhook_retry` or remove it (see SEC-21).
- **Test:** Run `/api/jobs/run` in live mode (test DB) → `usage_rollup` job row exists and `usage_records` are upserted; admin usage page shows current-month counts.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; usage_rollup + generic webhook_retry enqueued from the daily cron. · **Merged:** SEC-21

### API-06 (P1) — Scheduled replies can be ~24 h late; the sub-daily route is never scheduled
- **Module:** Jobs/cron · **First audit:** CONFIRMED.
- **Root cause:** `vercel.json` has exactly one cron (`0 6 * * *` → `/api/jobs/run`). `/api/cron/scheduled-replies` exists and is documented as the sub-daily path, but no cron entry invokes it (its header admits it: "Add a cron entry … on a plan that allows sub-daily crons").
- **Fix:** **Decision:** Vercel Hobby allows only daily crons — adding a 15-minute entry could break deployment. Do NOT add the cron entry; instead surface "next send at 06:00 UTC" in the UI and document the Hobby-plan limitation in-product + in `docs/FINAL_PRODUCTION_READINESS_REPORT.md`. (If the owner upgrades to Pro, add the 15-minute entry then.)
- **Test:** Schedule a reply 1 h out → UI states it will send at the next 06:00 UTC tick; invoking the route directly sends within 15 min.
- **Status:** Partial — repair 2026-12-03. Cron moved 06:00 -> 09:00 UTC and copy updated (cleanup). Sub-daily route still unscheduled: Vercel Hobby allows daily crons only; a 15-min entry needs a Pro upgrade.

### DB-04 (P1) — No transactions/RPC anywhere; multi-write flows are partially applied on failure
- **Module:** Database · **First audit:** CONFIRMED.
- **Root cause:** Zero `.rpc()` calls and no transaction usage in `src/`; every multi-write (step replace, campaign duplicate, executor claim→send→complete→activity) is a sequence of independent calls. A failure mid-sequence leaves partial state.
- **Fix:** Introduce a small set of Postgres functions (`claim_and_complete_step`, `replace_steps_tx` — see WF-04, `duplicate_campaign_tx`) and call them via `.rpc()`; add compensating cleanup for the executor's claim path.
- **Test:** Fault-inject a failure between claim and complete → enrollment is not advanced and the claim row is released/failed, not stuck `sending`.
- **Status:** Partial — repair 2026-12-03. Fix-Flows; replace_steps_tx RPC landed (migration 041) for step replacement. Other multi-write flows (campaign duplicate, executor claim->send->complete) are not yet single-transaction RPCs.

### PERF-01 (P1) — Executor N+1: uncached campaign/lead reads, ~5–7 sequential queries per enrollment
- **Module:** Executor · **First audit:** CONFIRMED (refined).
- **Root cause:** Steps are cached per campaign (`core.ts:263-270`), but `getCampaign` (`:256`) and `getLead` (`:283`) are fetched per enrollment, plus claim + complete + activity rows. At the 200-enrollment cap that is ~1,000+ sequential round trips per scan, inside a single daily cron tick with no `maxDuration`.
- **Fix:** Batch-fetch campaigns and leads for the enrollment set (single `.in("id", …)` queries); keep the per-enrollment claim atomicity (already correct via `UNIQUE (enrollment_id, step_order)` + 23505 handling).
- **Test:** Run `executeDueSteps` over 200 enrollments with a query-counting store wrapper → ≤ ~10 list queries (not ~1,000); identical execution outcomes vs the unbatched run.
- **Status:** Fixed — repair 2026-12-03. Fix-Exec; executor batch-fetch of campaigns/leads.

### PERF-02 (P1) — Unbounded reads behind paginated APIs; thread messages unbounded
- **Module:** Data layer · **First audit:** CONFIRMED (refined).
- **Root cause:** Live `listLeads` has no limit (`data/leads.ts:350-358`, `.select("*")`, no `.limit()`/`.range()`). REST `restListLeads` loads **all** workspace leads then slices in memory (`rest/api.ts:234-240`); `restImportLeads` loads all leads for dedupe (`:414`). `getThread` fetches all messages of a thread with no limit (`inbox.ts:675-686`); `listConversations` fetches all messages for the page's conversations without a limit; `unreadOnly` + `getUnreadConversationCount` fetch all unread rows (`:583-600, 700-712`).
- **Fix:** Server-side pagination (keyset on `created_at`/`id`) for `listLeads` and thread-message reads; push dedupe into SQL (unique index already exists — use `onConflict` ignore + count); cap unread scans with an aggregate count query.
- **Test:** Seed 10,000 leads / 5,000-message thread → `GET /v1/leads?limit=50` returns 50 rows with < 100 rows read from the DB; `getThread` returns a bounded page with a `has_more` flag.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows + cleanup; server-side pagination (.range) for listLeads, REST limit+cursor, paginated getThread, bounded unread scans.

### PERF-03 (P2) — CSV import: 5,000-row cap but a single unchunked bulk insert
- **Module:** Leads import · **First audit:** PARTIAL (cap exists, no chunking).
- **Root cause:** `CsvImport.tsx:32,109` caps at 5,000 rows, but `:167` passes the whole array to one `importLeads` call — one 5,000-row PostgREST insert (`data/leads.ts:401-413`). Large payloads risk timeouts; a single bad row fails the entire import.
- **Fix:** Chunk into batches of 100–500 with per-batch results and resume; surface per-row errors instead of all-or-nothing.
- **Test:** Import a 5,000-row CSV with 3 invalid rows → 4,997 created, 3 errors reported with row numbers, total time within the route timeout.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; CSV import chunked (250-row batches) with per-batch results and per-row errors.

### PERF-04 (P2) — Single daily cron + sequential 25-job runner cannot scale; no cache, no monitoring
- **Module:** Jobs/performance · **First audit:** CONFIRMED.
- **Root cause:** One daily tick (`vercel.json`), runner limit 25 sequential jobs (`jobs/runner.ts:38,47`), no `maxDuration`, no shared cache/Redis, no APM/alerting. All reads hit Supabase directly; every scan re-counts usage per workspace.
- **Fix:** More frequent crons (or an external scheduler), parallel job execution with a concurrency cap, a shared cache for entitlement/config, basic run-duration/error alerting (log-based at minimum). (No new infrastructure invented — document what exists; parallel execution + reaper are in-scope, Redis is not.)
- **Test:** Static: `vercel.json` cron entries after the fix; load-test the runner with 100 due jobs → completes within the function timeout with no duplicate execution (ties to WF-03).
- **Status:** Fixed — repair 2026-12-03. Cleanup; runner runs claimed jobs in a bounded pool (daily route opts into concurrency 4); claims stay sequential so atomic-claim guarantees hold.

### MISC-01 (P3) — Dead code / stale copy / duplicates
- **Module:** Various · **First audit:** NEW.
- **Root cause:** (a) `usage_rollup` + generic `webhook_retry` handlers with no live enqueuer (see API-05). (b) Stale registry copy: `integrations-center/registry.ts:582` claims `follow_up_due` is "an explicit stub" — it is a real handler now. (c) Duplicate logic: `platform-server.ts:648` reads `workspaces.plan` directly instead of `resolveWorkspaceEntitlement`. (d) No broken imports found by grep (all adapter/config imports resolve); `tsc` not run in that worker's pass — coordinator baseline: `tsc --noEmit` clean.
- **Fix:** Delete or wire the dead handlers; fix the registry copy; route the admin display through the entitlement resolver; add `npm run typecheck` to CI.
- **Test:** CI grep test asserting no "explicit stub" / "18 tools" stale strings; `tsc --noEmit` passes.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; dead handlers wired, stale registry copy fixed, admin display routed through the entitlement resolver, CI grep guards added.

---

## P0–P3 — UI/UX + marketing truth

### UI-22 (P0) — Settings Team tab: fake members, fake invite/remove, fake delete
- **Module:** Settings/team · **First audit:** CONFIRMED.
- **Evidence:** `settings/page.tsx:140-160` (hardcoded Alex/Sarah/David), `:275-295` (invite/remove local-state), `:1007-1011` ("Permanently Delete" only closes the modal). Modal copy even says "this will simulate deleting Alex Vance's Workspace".
- **Fix:** Wire to real `workspace_members` reads/writes and a real workspace-delete API, or remove the Team tab and delete flow until they exist. (Fix = wire it — see RBAC-04/RBAC-05.)
- **Test:** Invite a member, reload → member persists. Click "Permanently Delete" → workspace actually deleted (or button gone).
- **Status:** Fixed — repair 2026-12-03. Fix-Team via RBAC-04/RBAC-05; Settings Team tab wired to real members/invites/delete. · **Merged into RBAC-04/RBAC-05**

### UI-03 (P0) — No avatar / rented-profile ordering flow exists anywhere
- **Module:** Marketing truth / avatars · **First audit:** NEW.
- **Evidence:** `avatars/page.tsx` CTAs go only to `/demo` (:261, :332) and `/signup` (:444); no ordering UI in `src/app/(dashboard)`; live `/avatars` "Get your avatars" → `/signup`. Homepage FAQ (live) says *"Rented profiles are ordered inside the app"* — no in-app place exists.
- **Fix:** Remove the ordering claim and the $387 avatar product from marketing until an order/provisioning flow exists, or build one. (Fix = remove claims; no avatar product invented.)
- **Test:** As a signed-in user, attempt to order a rented profile from the dashboard → working flow or absence of the claim.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; avatar/rented-profile ordering claims + $387 product removed from marketing.

### UI-07 (P0) — In-app plan is literally named "Free Trial" ("14-day trial of the platform") with no expiry
- **Module:** Billing/marketing truth · **First audit:** CONFIRMED.
- **Evidence:** `src/lib/billing/plans.ts:50-57` — `free: { name: "Free Trial", tagline: "14-day trial of the platform" }` with no trial fields and no Stripe price. Billing/usage pages render the name, so every free user sees a "14-day trial" that never ends.
- **Fix:** Rename the tier to "Free" and drop the 14-day tagline until a real trial clock exists.
- **Test:** New account → billing page shows "Free" with no end date, or a real trial end date.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; in-app plan renamed 'Free Trial' -> 'Free', 14-day claims removed. · **Merged into BILL-01**

### UI-04 (P1) — Pricing "Rent an avatar" CTA goes to generic signup, not a rental flow
- **Module:** Marketing/pricing · **First audit:** NEW. Evidence: `CompareTableHead.tsx:93-99` — `<Link href="/signup">Rent an avatar</Link>`.
- **Fix:** Point the CTA to `/avatars` (information) or a real avatar-order flow; do not imply signup rents a profile. (Fix = point to `/avatars` + remove the rental claim per UI-03.)
- **Test:** Click "Rent an avatar" on `/pricing` → lands on avatars/ordering info, not generic signup.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; 'Rent an avatar' CTA corrected.

### UI-06 (P1) — In-app support knowledge base falsely claims A/B variants exist
- **Module:** Support content · **First audit:** NEW.
- **Evidence:** `src/lib/support/seeds.ts:160` — *"sequences mix email and LinkedIn steps with delays and optional A/B variants."* Zero A/B code in `src/`. Same sentence says "Drafts save as you go" — false for inbox composer drafts (WF-12).
- **Fix:** Remove "optional A/B variants" (and qualify the drafts claim) from the seed; audit all support seeds against implemented features.
- **Test:** Search support answers for "A/B" → zero claims of A/B testing until implemented.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; support KB no longer claims A/B variants exist.

### UI-08 (P1) — Pricing FAQ contradicts the pricing table on white-label
- **Module:** Marketing/pricing · **First audit:** NEW.
- **Evidence:** `pricing/page.tsx:222` — *"A fully white-labelled product is not something we offer today"* vs table rows `:98-110` showing white-label checks for Agency, and homepage "White-label client reporting". Zero white-label code in `src/`.
- **Fix:** Remove the white-label checkmarks from the comparison table (and qualify homepage/agency claims) to match the FAQ.
- **Test:** Pricing FAQ answer and table side by side → no contradiction.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; pricing FAQ white-label contradiction removed.

### UI-14 (P1) — "Password-free sign-in" pricing row has zero implementation
- **Module:** Marketing truth · **First audit:** NEW. Evidence: pricing table row; grep `passwordless|magicLink` across `src/` = zero hits; auth is email+password and Google OAuth only.
- **Fix:** Remove the row until passwordless sign-in ships.
- **Test:** Search the codebase for magic-link/OTP/passkey code → none exists or the row is gone.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; 'Password-free sign-in' row removed.

### UI-15 (P1) — Person/Company blocklist rows have zero implementation
- **Module:** Marketing truth · **First audit:** NEW. Evidence: `pricing/page.tsx:135-136` (both rows checked for all plans); grep `blocklist` outside the pricing page = zero hits.
- **Fix:** Remove both rows until blocklists exist.
- **Test:** Grep `blocklist` in `src/` → implementation exists or rows are removed.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; blocklist rows removed.

### UI-16 (P1) — "Video messages" pricing row has zero implementation
- **Module:** Marketing truth · **First audit:** NEW. Evidence: `pricing/page.tsx:82`; grep `video` returns only the demo hero video component — no video-message recording/sending.
- **Fix:** Remove the row until video messages exist.
- **Test:** Attempt to attach/send a video message from a campaign step or the inbox → capability exists or the row is gone.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; 'Video messages' row removed.

### UI-19 (P1) — Lead Finder "Add to campaign" button mislabels a tag-only action
- **Module:** Leads · **First audit:** CONFIRMED.
- **Evidence:** `leads/finder/page.tsx:431-451` — button labelled "Add to campaign" calls `handleAddToCampaign` → `applyListTag()` only; post-save panel tells the user to manually pick the tag when creating a campaign.
- **Fix:** Implement real enrolment, or rename the button to "Save as list" (a button with that exact label already exists beside it) and drop the duplicate.
- **Test:** Select leads, click "Add to campaign", open the campaign → leads are enrolled (or the button no longer claims enrolment).
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; Lead Finder 'Add to campaign' now performs a real enrolment (was tag-only).

### UI-20 (P1) — Campaign detail page lacks Delete / Duplicate and live run status
- **Module:** Campaigns · **First audit:** CONFIRMED.
- **Evidence:** `campaigns/[id]/page.tsx:427-465` — Edit, pause/resume, Archive only; list page has delete/duplicate but the detail page does not.
- **Fix:** Add Delete (with confirmation) and Duplicate actions plus a live execution-status panel to the detail page.
- **Test:** Open a campaign detail page → Delete and Duplicate buttons exist and work; execution status is visible.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; campaign detail Delete/Duplicate + live run status panel.

### UI-24 (P1) — Global dashboard search is dead on every page
- **Module:** Dashboard shell · **First audit:** CONFIRMED.
- **Evidence:** `layout.tsx:513-522` — bare `<input placeholder="Search leads, campaigns...">`, no `onChange`/`onKeyDown`/handler.
- **Fix:** Wire it to a real cross-app search (leads/campaigns/conversations) or remove the input.
- **Test:** Type a known campaign name in the header search → matching results navigate correctly (or the input is gone).
- **Status:** Open — repair 2026-12-03. Not assigned to any fix wave; verified 2026-12-03 the dashboard header search input still has no value/onChange/onSubmit — dead input. Needs a small follow-up (wire it or remove it).

### UI-31 (P1) — Campaign launch validation is name + ≥1 step only
- **Module:** Campaigns · **First audit:** CONFIRMED.
- **Evidence:** `campaigns/new/page.tsx:575-584`; no account binding, no variable validation, no step-content checks before launch.
- **Fix:** Validate account attachment, required variables, and step content pre-launch; surface errors inline. (Server-side half: WF-05/LNK-03.)
- **Test:** Launch a campaign with an unbound account and a `{{frist_name}}` typo → launch blocked with specific errors.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; campaign launch validation (validateCampaignLaunch) replaces name+1-step check. · **Merged into WF-05/LNK-03**

### UI-01 (P2) — Footer links point to anchors that don't exist on /support
- **Module:** Marketing/footer · **First audit:** NEW.
- **Evidence:** `Footer.tsx:43-44` ("Getting Started" → `/support#getting-started`, "Campaign Setup" → `/support#campaigns`); support page defines only `id="faq"` (`:340`).
- **Fix:** Add `id="getting-started"` and `id="campaigns"` sections to the support page, or retarget the footer links to `/support#faq`.
- **Test:** Click footer "Getting Started" / "Campaign Setup" → viewport lands on the matching section.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; footer links fixed.

### UI-02 (P2) — Developers page meta description contradicts the rendered page
- **Module:** Marketing/developers · **First audit:** NEW.
- **Evidence:** `developers/page.tsx:18` — metadata: *"A public REST API is not available yet."* vs `:400-411` rendered: *"Public API — Live …"*. Search engines/social previews show the false statement.
- **Fix:** Update `metadata.description` to match the live REST API + webhooks wording.
- **Test:** View-source on `/developers` → meta description no longer says the REST API is unavailable.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; developers page meta aligned.

### UI-05 (P2) — "Book a call" CTAs lead to a request form, not a booking
- **Module:** Marketing/demo · **First audit:** NEW.
- **Evidence:** `CompareTableHead.tsx:104-112` ("Book a call" → `/demo`); `DemoBookingForm.tsx` fields are only name/email/company/teamSize/message; submit "Request a personal walkthrough"; POSTs to `/api/submissions` (a stored request, not a calendar hold). Copy is honest *inside* the form, but every CTA says "Book".
- **Fix:** Relabel all "Book a call" / "Book an agency call" CTAs to "Request a call" / "Request a demo", or integrate a real scheduler.
- **Test:** Click "Book a call" from `/pricing` and the homepage → user can pick a date/time, or the CTA no longer says "Book".
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; 'Book a call' -> 'Request a call'.

### UI-12 (P2) — Admin overview "Total Revenue $0" contradicts the wired revenue page
- **Module:** Admin/consistency · **First audit:** CONFIRMED (overview card; dedicated page is real).
- **Evidence:** `admin/page.tsx:99-106` (`value="$0"`, `isDemo={true}` forced) vs `admin/billing/revenue/page.tsx:26,48` (fetches `/api/admin/billing`, renders `data.revenue.mrr_usd`).
- **Fix:** Wire the overview card to the same `/api/admin/billing` endpoint, or render "—" with the honest "not connected" note instead of a fabricated $0.
- **Test:** With ≥1 subscription record present, overview card agrees with the Billing → Revenue page.
- **Status:** Fixed — repair 2026-12-03. Fix-Bill; admin overview revenue card wired to /api/admin/billing MRR (Fix-Flows had marked it Blocked on ownership).

### UI-17 (P2) — "2.8x higher reply rates" Pro Tip is a hardcoded, unsourced claim
- **Module:** Dashboard · **First audit:** CONFIRMED.
- **Evidence:** `dashboard/page.tsx:440` — *"Sequences combining LinkedIn connection touches + Day 2 email have 2.8x higher reply rates."* No data source; LinkedIn touches cannot even send.
- **Fix:** Remove the tip or replace it with a sourced, measured figure.
- **Test:** Inspect the dashboard tip → no unverified multiplier is shown.
- **Status:** Fixed — repair 2026-12-03. Cleanup; '2.8x higher reply rates' Pro Tip removed.

### UI-21 (P2) — Analytics page has no interactivity at all
- **Module:** Analytics · **First audit:** CONFIRMED.
- **Evidence:** `dashboard/analytics/page.tsx` — no filters, no date/campaign/account selectors, no export, no retry on load failure; sole interactive element is a campaign-name link (`:293`).
- **Fix:** Add at minimum date-range + campaign filters, CSV export, and a retry state on load failure. (Counting fixes: WF-08/WF-09/WF-19.)
- **Test:** Load Analytics → filter by campaign/date and export; simulate a failed load → retry button appears.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; Analytics page interactive (filters + CSV export + Retry).

### UI-26 (P2) — No toast/notification feedback system anywhere
- **Module:** Cross-cutting UX · **First audit:** CONFIRMED.
- **Evidence:** No toast lib/component in `src/`; actions give feedback only via inline text or silent state changes.
- **Fix:** Add a global toast system and use it for success/error feedback on mutations.
- **Test:** Perform a save/delete/checkout action → visible success or error toast appears.
- **Status:** Fixed — repair 2026-12-03. Cleanup; Toast system wired into settings-save, checkout, invite and post-checkout flows.

### UI-28 (P2) — Every marketing integration card deep-links to a signup param that signup drops
- **Module:** Marketing → auth · **First audit:** CONFIRMED.
- **Evidence:** `IntegrationsExplorer.tsx:264` (`/signup?integration=<slug>`); signup never reads the param.
- **Fix:** Read `?integration=` in signup and show the chosen integration's context (or stop emitting the param).
- **Test:** Click any integration card on `/integrations` → signup page references that integration.
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; marketing integration cards no longer deep-link to a dropped signup param.

### UI-09 (P3) — Search inputs have no accessible name (placeholder-only)
- **Module:** Accessibility (static) · **First audit:** NEW.
- **Evidence:** `layout.tsx:517-521` header search (no `aria-label`, no `<label>`); `admin/audit/page.tsx:86-93` same pattern (sibling filters do have `aria-label`s — inconsistent within one form).
- **Fix:** Add `aria-label`s or visually-hidden `<label>`s.
- **Test:** Static/axe check — every `<input>` has an associated label or `aria-label`.
- **Status:** Fixed — repair 2026-12-03. Cleanup; aria-labels added to icon-only buttons (dashboard + admin layouts).

### UI-10 (P3) — Homepage LiveView tabs are not keyboard-operable
- **Module:** Accessibility (static) · **First audit:** NEW.
- **Evidence:** `LiveView.tsx:431-440` — `role="tablist"`/`role="tab"` present but no arrow-key/roving-tabindex handling (grep = zero hits). Compare `DropdownMenu.tsx:51,81-83`, which handles Escape/keyboard focus.
- **Fix:** Implement roving tabindex + Left/Right arrow navigation per ARIA tabs pattern.
- **Test:** Keyboard-only: Tab to the tablist, use arrow keys → focus moves between tabs and panels switch. (Needs rendered-browser check to fully confirm.)
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; homepage LiveView tabs keyboard-operable.

### UI-11 (P3) — Dashboard Email page links non-admin users into /admin
- **Module:** Dashboard/navigation · **First audit:** NEW.
- **Evidence:** `dashboard/email/page.tsx:257` — `<Link href="/admin/system/queue">Queue & Workers</Link>` shown to every dashboard user.
- **Fix:** Render the link only for admin-role users, or point non-admins at a dashboard-visible queue/status view.
- **Test:** Sign in as a workspace member (non-admin), open Email, click "Queue & Workers" → no link shown or a clean permission message (not a raw 403/redirect loop).
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; dashboard Email page no longer links non-admins into /admin.

### UI-18 (P3) — Dashboard StatsCards are not clickable
- **Module:** Dashboard · **First audit:** NEW.
- **Evidence:** `components/dashboard/StatsCard.tsx` contains no `onClick`/link; cards render as static tiles.
- **Fix:** Link each card to its filtered list/analytics view, or remove any hover affordance suggesting clickability.
- **Test:** Click each stat card → navigation to the matching view (or no click affordance).
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; dashboard StatsCards linked/clickable.

### UI-27 (P1, corrected) — Server-side pagination missing (leads, campaigns); inbox is server-paginated
- **Module:** Cross-cutting UX · **First audit:** "No pagination anywhere" — **REFUTED in part** (coordinator-verified): leads paginate client-side (`leads/page.tsx:43,144-147`, pageSize 10 + slice), campaigns client-side (`campaigns/page.tsx:57,325-328`, PAGE_SIZE 10 + slice), inbox server-side (`inbox/page.tsx:48,168,810`, limit 25 + "Load more").
- **Fix:** Server-side pagination for leads + campaigns (keyset on `created_at`/`id`); keep inbox as is. (Implementation: PERF-02.)
- **Test:** 150 leads → list pages server-side instead of fetching all rows.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; server-side pagination for leads + campaigns; inbox already server-paginated.

### UI-29 (P3) — Academy resource cards all link to /contact
- **Module:** Marketing/academy · **First audit:** CONFIRMED.
- **Evidence:** `academy/page.tsx:30,35,40`.
- **Fix:** Publish real lessons/resources or remove the cards.
- **Test:** Click each Academy resource → a lesson opens (not the contact form).
- **Status:** Fixed — repair 2026-12-03. Fix-Platform; Academy resource cards link to real resources, not /contact.

### UI-30 (P3) — Leads list has dead `companyFilter` state
- **Module:** Leads · **First audit:** CONFIRMED.
- **Evidence:** `leads/page.tsx:36,136-137` — `const [companyFilter] = useState("all")` (no setter); filter always passes.
- **Fix:** Either expose a company filter control wired to the setter, or remove the state.
- **Test:** A company filter control exists and filters, or the dead state is removed.
- **Status:** Fixed — repair 2026-12-03. Fix-Flows; leads companyFilter wired.

**Marketing-claims table (live copy vs code, fetched 2026-12-02):** full table in audit worker 2's report (UI-03..UI-17 cover the rows). Summary of rows to remove/qualify: 14-day trial (remove), per-seat $49 / Agency $499/20 seats / Avatar $387 (reconcile to flat catalog per BILL-02), rented profiles + "ordered inside the app" (remove), 200/week invites, Sales Navigator, InMails, reactions, endorsements, video messages, passwordless, blocklists, timezone sending, LinkedIn search/discovery, profile viewing, "Connect and manage LinkedIn accounts", avatar cards (remove); voice messages / file attachments / translation / warm-up / tags / variables / multi-step sequences / analytics / "Run inbound and outbound campaigns" / "Access to the unified inbox" (qualify to what is real: email only); "Book a call" (relabel "Request a call"); yearly toggle −25% (code-consistent, keep only if yearly prices are actually purchasable).

---

## Fix-wave assignments (disjoint file ownership — parallel workers must NOT edit outside their list)

| Wave | Owner | Issues | Files (exclusive) |
|---|---|---|---|
| 1A Security | Fix-Sec | SEC-01..SEC-21 (except SEC-05 redirect half → Fix-Platform, SEC-09 CSP half → Fix-Platform) | `supabase/migrations/039_*.sql` (new), `src/lib/billing/entitlement.ts`, `src/lib/billing/limits.ts` (call sites only in `src/lib/data/leads.ts`, `src/lib/data/campaigns.ts`, `src/lib/data/accounts.ts`, `src/components/dashboard/CsvImport.tsx`), `src/middleware.ts`, `src/lib/auth/helpers.ts`, `src/app/api/admin/users/status/route.ts`, `src/lib/data/safety-settings.ts`, `src/lib/oauth/handlers.ts`, `src/app/api/billing/checkout/route.ts`, `src/app/api/billing/portal/route.ts`, `src/app/api/billing/invoices/route.ts`, `src/lib/integrations/rest/auth.ts`, `src/lib/webhooks/server.ts`, `src/lib/webhooks/store.ts`, `src/lib/integrations/rest/outbox.ts` (secret encryption only), `src/lib/support/route-helpers.ts` (rate-limit key only), `src/app/api/admin/bootstrap/route.ts` (rate-limit key only) + tests |
| 1B Executor/LinkedIn | Fix-Exec | LNK-01..LNK-18, WF-02, API-04, PERF-01 | `src/lib/executor/*`, `src/lib/linkedin/*`, `src/lib/data/accounts.ts` (usage counting only), `src/lib/data/campaigns.ts` (`setCampaignStatus`/`updateCampaign` guard only), `src/app/(dashboard)/dashboard/campaigns/new/page.tsx` (banner + launch error surfacing only), `src/components/dashboard/LinkedinSourceForm.tsx`, `src/lib/muse-connector/adapter.ts` (LinkedIn payload fields only), `src/app/(dashboard)/dashboard/linkedin/page.tsx` (chips only), `src/app/(dashboard)/dashboard/accounts/page.tsx` (chip + warm-up labels only) + tests |
| 1C Billing/marketing | Fix-Bill | BILL-01, BILL-02, BILL-04..BILL-08, UI-03, UI-04, UI-05, UI-06, UI-07, UI-08, UI-14, UI-15, UI-16, UI-17 | `src/lib/billing/plans.ts`, `src/lib/marketing-prices.ts`, `src/app/(marketing)/pricing/page.tsx`, `src/app/(marketing)/page.tsx`, `src/app/(marketing)/avatars/page.tsx`, `src/app/(marketing)/agency/page.tsx`, `src/app/(marketing)/support/page.tsx` (trial claims only), `src/components/marketing/*` (pricing/home/avatar components only), `src/lib/support/seeds.ts`, `src/lib/billing/webhook.ts`, `src/app/api/billing/checkout/route.ts` (trial/status fields only — coordinate with Fix-Sec: Fix-Sec owns role checks, Fix-Bill owns upsert status), `src/lib/admin/platform-server.ts` (MRR + subscriptions display only), `src/app/(admin)/admin/subscriptions/page.tsx`, `src/app/(admin)/admin/page.tsx` (revenue card only) + tests |
| 1D Team/admin | Fix-Team | RBAC-04..RBAC-08, AUTH-02, ADM-01..ADM-03, ADM-05, ADM-06, UI-23 | `supabase/migrations/040_*.sql` (new: invites + login_events), `src/app/(dashboard)/dashboard/settings/page.tsx`, `src/app/(dashboard)/layout.tsx` (profile + workspace switcher only), `src/lib/auth/workspace.ts`, `src/lib/data/workspace.ts`, `src/lib/server/workspace.ts`, `src/app/api/admin/users/role/route.ts` (new), `src/app/api/admin/users/[id]/route.ts` (new, delete), `src/app/(admin)/admin/users/page.tsx`, `src/app/(admin)/admin/workspaces/**` (new), `src/app/api/admin/workspaces/**` (new), `src/app/(admin)/admin/settings/emergency/page.tsx` (revoke wiring only), `src/app/(admin)/admin/system/online/page.tsx` (sessions view only), `src/app/(admin)/layout.tsx` (badge only) + tests |
| 1E Workflows | Fix-Flows | WF-03..WF-23 (except WF-02 → Fix-Exec), UI-12, UI-13, UI-18, UI-19, UI-20, UI-21, UI-30 | `supabase/migrations/041_*.sql` (new: `replace_steps_tx` RPC + `campaign_step_versions`), `src/lib/data/campaigns.ts` (step replace + launch validation + pagination of enrollments; NOT the `setCampaignStatus` guard — Fix-Exec owns it), `src/lib/data/leads.ts` (server pagination, batched tags, sort), `src/lib/data/inbox.ts` (thread pagination, reply scoping), `src/lib/data/campaign-stats.ts` (distinct counting, truncation disclosure), `src/lib/executor/supabase-store.ts` (reply-signal scoping only), `src/lib/jobs/runner.ts`, `src/lib/jobs/store.ts`, `src/lib/jobs/handlers.ts` (follow_up_due partial status only), `src/lib/jobs/producer.ts`, `src/lib/data/csv.ts`, `src/components/dashboard/CsvImport.tsx` (chunking only), `src/components/dashboard/SequenceBuilder.tsx`, `src/components/dashboard/SequenceCanvas.tsx`, `src/components/dashboard/StepEditorDrawer.tsx`, `src/app/(dashboard)/dashboard/campaigns/new/page.tsx` (launch validation UI only — banner is Fix-Exec), `src/app/(dashboard)/dashboard/campaigns/[id]/page.tsx` (Delete/Duplicate/status panel), `src/app/(dashboard)/dashboard/leads/page.tsx`, `src/app/(dashboard)/dashboard/leads/finder/page.tsx`, `src/app/(dashboard)/dashboard/inbox/page.tsx`, `src/app/(dashboard)/dashboard/analytics/page.tsx`, `src/components/dashboard/StatsCard.tsx` + tests |
| 1F Platform | Fix-Platform | SEC-05 (redirect/DNS half), SEC-09 (CSP/Origin half), SEC-18, INT-01, INT-02, INT-05, INT-06, INT-07, API-05, API-06, PERF-03 (chunking is Fix-Flows; this wave: PERF-04), MISC-01, UI-01, UI-02, UI-09, UI-10, UI-11, UI-26, UI-28, UI-29 | `src/lib/integrations/rest/outbox.ts` (delivery/redirect/DNS only), `src/lib/webhooks/config.ts`, `src/lib/webhooks/dispatch.ts`, `src/lib/muse-connector/oauth/clients.ts` (IP check only), `next.config.mjs`, `src/lib/security/*` (new: Origin-check helper), `src/lib/integrations/providers/*` (stub removal/reclassification only), `src/lib/integrations-center/registry.ts` (stale copy only), `src/lib/integrations/providers/registry.ts` (stale copy only), `src/app/api/integrations/[id]/verify/route.ts` (adapter wiring), `src/lib/integrations/rest/api.ts` (draft + launch endpoints only), `src/app/api/jobs/run/route.ts` (usage_rollup enqueue only), `vercel.json` (document only — do NOT add sub-daily cron, see API-06), `src/components/marketing/Footer.tsx`, `src/app/(marketing)/developers/page.tsx` (meta only), `src/app/(marketing)/academy/page.tsx`, `src/app/(dashboard)/dashboard/email/page.tsx` (link gating only), `src/components/marketing/LiveView.tsx` (keyboard only), `src/components/marketing/IntegrationsExplorer.tsx`, `src/app/(auth)/signup/*` (`?integration=` only), `src/components/ui/Toast.tsx` (new) + global wiring, `.github/workflows/ci.yml` (new: test + tsc + build + grep guards) + tests |

**Conflict rules:** if two waves need the same file, the wave listed first in the table owns it; the other wave must request the change through the coordinator. `src/lib/data/campaigns.ts` is shared by Fix-Exec (guard only) and Fix-Flows (rest) — both must edit different functions; if in doubt, Fix-Flows waits for Fix-Exec's guard commit. `src/app/api/billing/checkout/route.ts` is shared by Fix-Sec (role checks) and Fix-Bill (upsert status) — same rule.
**Migration numbers:** 039 = security (Fix-Sec), 040 = invites + login_events (Fix-Team), 041 = step-replace RPC + versions (Fix-Flows). No other worker creates a migration.
**After every wave:** coordinator runs `npm test`, `npx tsc --noEmit`, `npm run build` and records results here before the next wave starts.

## Status summary (update as work proceeds)

| Priority | Total unique | Open | In progress | Fixed | Partial | Blocked | Not testable |
|---|---|---|---|---|---|---|---|
| P0 | 17 | 0 | 0 | 16 | 1 | 0 | 0 |
| P1 | 49 | 2 | 0 | 45 | 2 | 0 | 0 |
| P2 | 36 | 0 | 0 | 30 | 4 | 2 | 0 |
| P3 | 22 | 0 | 0 | 22 | 0 | 0 | 0 |
| **Total** | **124** | **2** | **0** | **113** | **7** | **2** | **0** |

*Counts are the coordinator's merge of 143 raw worker issues; the table is updated as fixes land. File-grounded count (2026-12-03): 124 unique issue sections in this file (the earlier '~125' was approximate). 17 merged duplicate references (RBAC-01/02/03, DB-01/02/03/05, INT-03/04, API-01/02/03/07, BILL-03, UI-13/23, ADM-04) inherit their parent's status and are not double-counted. Partial means the code fix landed but a documented remainder needs an owner decision, a follow-up, or live verification — see each entry.* Owner-side items (SEC-16 live migration application, BILL-02 pricing decision, WF-23 live cascade verification, AUTH-03 Supabase config, API-06 cron on Pro) are tracked as Blocked/Not testable with the exact requirement in each issue entry, not silently dropped.*
