# NxtSend — Final Production Readiness Report

**Repair programme:** autonomous repair authorised by the owner 2026-12-02 23:52 +06 (re-audit independently, fix → test → re-test per issue P0 → P3, commit + push; owner adds API keys/OAuth credentials later).
**Baseline commit:** `3a39839` (`3a3983944f1dc562c00efa4c63198c88e460faea`) — the commit the 2026-12-02 readiness audit examined.
**Repair completed:** 2026-12-03. **This report covers the repair work only; it does not re-audit the whole product from scratch.**
**Verdict: CONDITIONALLY READY — code fixes complete and green, but NOT production-ready until the owner-side items in §9 are done (live migrations, env vars, Stripe decision, live verification). LinkedIn automation remains NOT SUPPORTED and must never be sold as working.**

---

## 1. What was audited

| Audit | Date | Findings |
|---|---|---|
| First readiness audit (10 docs, `docs/audit/`) | 2026-12-02 | 309 classified: 171 PASS, 87 PARTIAL, 21 FAIL, 19 MISSING, 9 NOT TESTABLE, 2 BLOCKED. Verdict: NOT READY as a LinkedIn automation SaaS. |
| Second independent audit (this repair, Phase A) | 2026-12-02 | 6 read-only workers, every first-audit claim re-verified against the tree. **143 raw issues → 124 unique issue sections** (`docs/REPAIR_ISSUE_INVENTORY.md`). Priority: P0 17, P1 49, P2 36, P3 22. |

The second audit **corrected** several first-audit claims (full table in `docs/REPAIR_ISSUE_INVENTORY.md`, "Corrections to the first audit"): the test suite DOES exist and runs (the first audit's "no runnable suite found" / TEST_RESULTS.md §3 is refuted — `vitest.config.ts` + 118 `__tests__` dirs); pagination exists client-side (the gap is unbounded reads, now fixed); per-campaign history UI exists; bulk tag exists; CSV export is real; adapter counts were overstated (52 functional, not 64); "33 policy-less tables" corrected to 32; "skipped steps consume budgets" is only partly true; "no CSRF at all" is refined (SameSite=Lax mitigates partially); "WITH CHECK missing is the hole" is refined (the predicate constrained only `owner_id`, not `plan`).

## 2. Totals — identified, fixed, tested

| | Count |
|---|---|
| First-audit findings (2026-12-02) | 309 |
| Second-audit raw issues | 143 |
| Second-audit unique issues (after merging 17 duplicates into parents) | **124** |
| **Fixed** | **113** |
| **Partial** (code landed; documented remainder needs owner/follow-up/live check) | **7** |
| **Blocked** (external / by design) | **2** |
| **Open** (not fixed in this repair) | **2** |
| New migrations added | 4 (039 security, 040 workspace/team/admin, 041 campaign steps tx, 042 LinkedIn blocked status) |
| New docs added | `docs/USER_API_SETUP_GUIDE.md`, `docs/REPAIR_ISSUE_INVENTORY.md`, this report |

**Per-priority:** P0 17 (16 Fixed, 1 Partial — BILL-02 pricing decision); P1 49 (45 Fixed, 2 Partial, 2 Open); P2 36 (30 Fixed, 4 Partial, 2 Blocked); P3 22 (22 Fixed).

**Partial (7):** SEC-09 (CSP enforcing; broader Origin rollout pending), SEC-10 (non-HttpOnly cookies — documented accepted limitation, server-only session refactor is the follow-up), SEC-12 (broad demo-mutation refusal deliberately not done — it would break the demo admin console's documented behaviour), SEC-16 (health probe in code; live application of migrations 021/039 is owner-side), BILL-02 (flat-catalog alignment done; owner pricing decision open), API-06 (cron moved to 09:00 UTC; sub-daily route still unscheduled — Vercel Hobby allows daily crons only), DB-04 (step-replace RPC landed; other multi-write flows not yet single-transaction RPCs). Merged duplicates API-02/API-07 inherit SEC-09/SEC-12 Partial.

**Blocked (2):** LNK-13 (no LinkedIn OAuth — no lawful path for standard developers; by design), AUTH-03 (signups-closed flag is UI-only; owner must disable signups/Google provider in the Supabase dashboard).

**Open (2):** AUTH-01 (Google sign-in button cannot distinguish a disabled Google provider — generic error shown), UI-24 (dashboard header global search input is dead — no value/onChange/onSubmit). Both are small, isolated follow-ups; neither blocks the rest.

## 3. Verification results (coordinator-run, 2026-12-03)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | **exit 0, 0 errors** (independently re-run by the coordinator after the cleanup pass) |
| `npm run build` | **exit 0** (full route table rendered; independently re-run by the coordinator) |
| `npm test` (full suite) | **exit 0 — 251 files, 2,573 tests, 0 failed** (baseline at 3a39839 was 224 files / 2,293 tests; +280 tests added during the repair; independently re-run by the coordinator) |
| `npm run lint` | **exit 0, 3 warnings** (all pre-existing `react-hooks/exhaustive-deps` in audit/integrations pages; none introduced by the repair) |
| `npm audit` | **BLOCKED — exit 1, registry proxy 403** (`POST https://registry.npmjs.org/-/npm/v1/security/audits/quick — policy_denied`, policy `zz_managed_internal_spaces_package_registries`). Same block as 2026-12-02. Dependency vulnerabilities are therefore **NOT verified** — see §9. |
| Secret scan of the diff | **Clean** — no literal keys/tokens/passwords/private keys; no `.env`/credential files; no long high-entropy literals (hits were code identifiers and test fixtures only). |
| Migration sequence | 039, 040, 041, 042 present and consistent (static check only — **live application NOT TESTABLE here**). |
| Live deployment check | **NOT DONE from here** — Vercel is not connected to Muse. The owner must confirm the new deployment lands (previous deploys lagged up to ~20 h once, 2026-11-18) and check the homepage `buildId` changes. |

Two repair-process defects were found and fixed during the work (recorded honestly): (a) one fix wave pushed a commit while `npm run build` was failing because a piped `grep` had masked the failure — the build break (server import in a client page) was fixed in the next commit and all later builds were verified with exit codes captured directly, never through a pipe; (b) two workers both created migration `039` — the LinkedIn one was renumbered to `042` in the cleanup pass.

## 4. Security improvements (P0/P1)

- **Plan self-upgrade closed (SEC-01/SEC-02):** migration 039 adds `WITH CHECK (plan = OLD.plan)` on UPDATE and `plan = 'free'` on INSERT; `resolveWorkspaceEntitlement` never reads the client-writable `workspaces.plan` column — entitlement is authoritative from the Stripe subscription record (lapsed subscription → Free). Regression tests included.
- **Suspension stops live sessions (SEC-03/SEC-04):** `getCurrentUser()` returns null for suspended users; middleware signs them out (cookies deleted, redirect to `/login?error=suspended`); suspension is enforced in REST contexts, n8n API-key auth, webhook callers and billing routes (403 `account_suspended`). Live verification that an issued JWT disappears from `auth.sessions` is owner-side (GoTrue JWTs are stateless until expiry, default 1 h).
- **Plan limits enforced server-side (SEC-15):** `limits.ts` helpers + enforcement in lead-create, CSV import (whole batch must fit; pre-flight quota check), campaign-create (duplicates included) and account-connect; the daily `usage_rollup` is now enqueued from `/api/jobs/run`. A one-row race overshoot per concurrent create is documented in `limits.ts`.
- **SSRF hardened (SEC-05/SEC-18):** `fetchWithSsrfGuard` (manual redirects, ≤5 hops, per-hop re-validation + delivery-time DNS check); IPv6 ULA/link-local, CGNAT and non-decimal IP encodings covered. Honest limit: no socket-level DNS pinning (sub-second rebinding window remains; true pinning needs a custom undici dispatcher, not available here).
- **Webhook secrets encrypted (SEC-06):** AES-256-GCM (`v1.` ciphertext) via the existing `encryptToken` pattern; legacy plaintext re-encrypts on next save; fail-closed (503) when the vault key is missing.
- **Input validation (SEC-07):** new `src/lib/validation/` (schemas + helpers + primitives). **112 route files** validated — 64 REST v1 routes, 44 session/admin routes, 4 n8n webhook routes. Exclusions with reasons: Stripe/Resend webhooks (signature-verified raw bodies), public support routes, no-body routes, one DELETE with optional body + query fallback, `muse/oauth/*` (form params). Three real schema bugs were found by the new tests and fixed (not test-weakened).
- **Role checks (SEC-08/RBAC-07):** migration 039 admin-gated deletes + safety-settings writes; `assertWorkspaceAdmin()` in the data layer; mailbox OAuth connect and billing routes require owner/admin.
- **CSP + Origin checks (SEC-09, Partial):** enforcing CSP in `next.config.mjs`; Origin-check helper + verify-route enforcement. Broader rollout into `resolveCenterContext`/`resolveAdminGate` is a documented follow-up. Runtime violation-freedom still needs a browser pass.
- **Rate limiting (SEC-11):** `clientKey` prefers `x-real-ip`, else the last `x-forwarded-for` hop. In-memory multi-instance limitation documented honestly (no shared store invented).
- **Database hardening (SEC-13/SEC-14/SEC-17):** `search_path = public` on all SECURITY DEFINER functions; named FKs with orphan cleanup first (NULL `workspace_id` rows preserved, audit orphans NULLed never deleted); `workspace_id` stability enforced by `WITH CHECK` on UPDATE policies.
- **Bootstrap re-mint closed (SEC-20):** a second bootstrap is refused when a prior `ADMIN_BOOTSTRAP` audit row exists; health route flags a still-set `ADMIN_BOOTSTRAP_SECRET`.
- **Documented accepted limitation (SEC-10):** session cookies are not HttpOnly because `@supabase/ssr` 0.3.0 uses `document.cookie` storage and the browser client reads/writes the session that way; flipping the flag breaks sessions. The follow-up is a server-only session architecture refactor. No application code reads `document.cookie` directly.

## 5. LinkedIn — what was fixed, what stays blocked

**The executor no longer silently consumes LinkedIn steps (LNK-01/02/03/05/07/08/09/10/11/15/17/18 — Fixed).** A LinkedIn step whose provider is unavailable is now recorded as **`blocked`**: no claim, no row, no advancement, no counter, `last_step_at` untouched, one aggregated `step_blocked_provider` activity entry per campaign per scan. Budgets increment only after real provider success. Launch is guarded by `assertLinkedInLaunchAllowed()` (`linkedin_provider_required`). The adapter interface now covers all 5 step types (`likePost`/`viewProfile`/`endorseSkills` added) with `getCapabilities()`; warm-up graduation requires ≥1 real `sent`; the "Connected" chip reads `auth_status` + `verifiedLive`; the wizard no longer promises sends that cannot happen; MCP LinkedIn payloads carry `providerState` + `linkedinSendingAvailable: false`. Migration 042 adds the `blocked` status. Tests prove a blocked step is retryable after configuration.

**What stays NOT SUPPORTED (never presented as active):** LinkedIn connection invites, DMs, Sales Navigator actions, profile visits, InMail and any automated LinkedIn sending. Re-verified from LinkedIn/Microsoft published docs during this repair: the official LinkedIn API exposes **no** invite/DM endpoint to standard developers, and "procure a LinkedIn-approved provider" has no basis in LinkedIn's published programmes (Compliance programme closed; SNAP not accepting new partners). No scraping, session-cookie harvesting, credential collection, stealth automation, proxy evasion or fake accounts were implemented. LNK-13 is **Blocked by design** (no LinkedIn OAuth built). The only clearly safe LinkedIn action is member-initiated one-off posting via `w_member_social`; sequence-driven bulk engagement would still breach LinkedIn User Agreement §8.2. **The product must not be sold as a LinkedIn automation SaaS until a lawful sending path exists — it does not today.**

## 6. Core workflows, team/RBAC, billing, admin

- **Jobs/executor (WF-03/04/05/06/07/13/14/17, API-03/04/05):** atomic job claiming + 10-min staleness reaper + 10-min handler timeout; `replace_steps_tx` RPC (migration 041) + `campaign_step_versions`; launch validation; branch steps labelled "stored but never run"; rendered-length check at send time (overlong steps deferred, never sent truncated); executor pages enrollments (no more 200-cap starvation) with a seen-set guard; reply detection scoped per campaign/channel; `scheduled` campaign status with an activation job and executor skip check; safety reads fail closed; `usage_rollup` + generic `webhook_retry` now enqueued from the daily cron.
- **Campaigns/sequences/leads/inbox/analytics (WF-08/09/10/11/12/15/16/18/19/20/21/22, UI-18/19/20/21/27/30):** analytics distinct-lead counting + simulated-vs-confirmed denominators + truncation badges; batched tag RPCs with `{applied, failed}`; inbox draft autosave; thread pagination (limit 1–500 + offset + total); "If connected" condition disabled (no acceptance data exists); workspace timezone setting applied in the executor; leads sort/edit drawer/company filter; Analytics filters + CSV export + Retry; enrollment pagination (25/page); sequence reorder buttons; timestamps with time + timezone; campaign Delete/Duplicate/status panel; Lead Finder "Add to campaign" now performs a real enrolment.
- **Cron/window (WF-02/API-06):** email steps now respect working hours (defer, don't drop); the daily cron moved **06:00 → 09:00 UTC** so it falls inside the default 09:00–18:00 window. Sub-daily scheduling is still not possible on Vercel Hobby (daily crons only) — a 15-minute entry needs a Pro upgrade.
- **Workspace/team/RBAC (RBAC-04/05/06/07/08, UI-22/23):** real invite flow (token-hash, 7-day expiry, accept endpoint; invite *email* delivery is not wired — the inviter gets a copyable accept link shown once); workspace create/switch/delete APIs; deterministic workspace resolution (earliest membership); role-change + ownership-transfer APIs; layout loads the real profile (demo shows a labelled "Demo User"); hardcoded fake members removed. Suspended-workspace write-blocking is enforced in `resolveCenterContext` write paths only — other resolvers / RLS-level enforcement remain a follow-up.
- **Admin (ADM-01/02/03/05/06, AUTH-02):** admin role-change + user-delete APIs (delete blocks with 409 + owned-workspace list when the user owns workspaces); admin workspaces list/detail + plan actions (grant/comp/cancel/refund); "Super Admin Mode" badge only for super_admin; error-log viewer + per-user timeline; Sessions view with per-user `auth.admin.signOut` revoke; migration 040 (`workspace_invites`, `login_events`, `error_events`, `workspaces.status`).
- **Billing + marketing truth (BILL-01/04/05/06/07/08, UI-03/04/05/06/07/08/12/14/15/16/17):** all 14-day trial claims removed; free tier renamed "Free Trial" → "Free"; per-seat $49, Agency $499/20 seats, Avatar $387, rented profiles/avatars, InMails, Sales Navigator, A/B testing, white-label, video messages, password-free sign-in and blocklists removed from marketing; voice/file attachments, translation, warm-up, tags, variables, sequences, analytics and inbox qualified to what is real (email only); "Book a call" → "Request a call"; admin MRR counts only active + paid trialing and prices annual at the monthly equivalent; Subscriptions page resolves interval/amount from the Stripe Price ID; abandoned checkout leaves an explicit `incomplete` row; webhook multi-item handling + idempotency race fixed; admin overview revenue card wired to `/api/admin/billing` MRR. **Annual catalog amounts use the advertised −25% model (9× monthly: Starter $441, Growth $1,341, Agency $2,691) — NOT owner-confirmed.**

## 7. Integrations + API platform + UI/UX + performance

- **Integrations (INT-01/02/05/06/07, MISC-01):** provider adapters are now reachable in production via the verify-route probe (34 wired ids; Apollo/Apify/Clay/ContactOut/SalesQL/ZoomInfo deliberately NOT probed — their `getCreditBalance()` returns null without calling the provider, so a probe would "verify" any key; they report "Connected but Not Verified — no live probe exists"); 5 pure-throw stub adapters removed from the connectable registry; draft + launch REST endpoints (12 new route files); RB2B reclassified webhook-only with an honest "no receiver route exists yet" note; all "18 tools" references corrected to 54; CI workflow added (`.github/workflows/ci.yml`: test + tsc + build + grep guards).
- **API platform:** Zod validation on 112 routes (§4); REST v1 message handling, searches and dropdowns unchanged in scope; in-memory rate limiting documented as a multi-instance limitation; no persistent idempotency ledger exists (a retried `create_campaign` / `create_sequence_step` may duplicate — documented in code and in the integration docs).
- **UI/UX:** every marketing claim above aligned; footer links, developers meta, Academy cards, integration-card signup params fixed; LiveView tabs keyboard-operable; Email page no longer links non-admins into `/admin`; StatsCards clickable; Toast system created and wired into settings-save, checkout, invite and post-checkout flows; aria-labels added to icon-only buttons (dashboard + admin layouts). **Still open:** AUTH-01 (Google provider-disabled message) and UI-24 (dead global search input).
- **Performance:** executor batch-fetch (PERF-01); server-side pagination for leads/threads/unread scans (PERF-02); CSV import chunked into 250-row batches with per-batch results (PERF-03); job runner runs claimed jobs in a bounded pool (daily route opts into concurrency 4; claims stay sequential so atomic-claim guarantees hold) (PERF-04). A real `dayStartInTimezone` double-offset bug was found by new tests and fixed during the repair.

## 8. Phase D — feature discovery

The first audit already compared NxtSend against HeyReach, Aimfox, Closely and Flow AI. This repair re-checked that comparison against the fixed code: **no additional safe, in-scope feature was found to add.** The gaps that remain are all blocked on external facts, not on missing code: LinkedIn sending (no lawful path), a real 14-day trial (pricing decision), sub-daily scheduling (Vercel plan), live provider connections (owner credentials). Deliberately NOT added: any feature for its own sake; no new infrastructure (no Redis, no shared rate-limit store, no persistent idempotency ledger) was invented. Onboarding, deliverability/account-health surfacing, reporting depth and collaboration beyond the repaired team system remain future product decisions for the owner, not repair items.

## 9. Remaining items — owner-side requirements (exact)

| # | Item | Exact requirement |
|---|---|---|
| 1 | **Apply migrations live** | In the Supabase SQL Editor, in order: **022–031, 036, 038, 039, 040, 041, 042** (032–035 and 037 do not exist). 039/040/041/042 are new in this repair. Until applied, live snippet/scheduled/safety saves, invites, step transactions and the security policies fail with honest errors. Migration 021's live application is also still unproven. |
| 2 | **Vercel env vars** | Set `TOKEN_ENCRYPTION_KEY`, `INTEGRATION_HUB_ENCRYPTION_KEY`, `CRON_SECRET` (new/required), plus the existing Supabase/Stripe/Resend/OAuth vars. Full list with per-var purpose: `docs/USER_API_SETUP_GUIDE.md` Appendix A (all 108 vars). Then redeploy and confirm the deployment lands. |
| 3 | **Pricing decision (BILL-02)** | "Which pricing model is real — flat Starter $49 / Growth $149 / Agency $299, or per-seat $49/seat, Agency $499/20 seats, Avatar $387/mo — and what are the actual Stripe Price IDs and their amounts (monthly and annual) in the live Stripe Dashboard?" Until answered, the code uses the flat catalog. Annual amounts in code (9× monthly) are unconfirmed. |
| 4 | **Live verification** | Live Supabase + Stripe + Resend + Google/Microsoft OAuth end-to-end (signup → bootstrap → checkout → webhook → email send) has never been run from here. Live grant flows on Muse/ChatGPT/Claude/Zapier/n8n/Make/Pabbly/Albato/Activepieces are untested. Platform submissions (Meta, OpenAI, Anthropic, Zapier, n8n) are NOT done and NOT claimed. |
| 5 | **`npm audit`** | Still BLOCKED by the registry proxy 403 — dependency vulnerabilities unverified. Retry from a network without the proxy policy, or run `npm audit` locally on the owner's machine. |
| 6 | **Suspended sessions** | After suspending a user, verify the session disappears from Supabase `auth.sessions` (issued JWTs live up to 1 h). |
| 7 | **AUTH-03** | When signups are closed, disable signups / the Google provider in the Supabase dashboard — the in-app flag alone cannot stop a crafted OAuth start. |
| 8 | **API-06** | Sub-daily scheduled replies need a Vercel Pro upgrade (Hobby allows daily crons only). |
| 9 | **Follow-ups (small)** | AUTH-01 (provider-disabled Google message), UI-24 (wire or remove the dead global search), SEC-09 broader Origin rollout, SEC-10 server-only session refactor, DB-04 remaining transactional RPCs, suspended-workspace enforcement beyond `resolveCenterContext`. |
| 10 | **Credentials** | Every integration credential (Stripe keys, Resend, Google/Microsoft OAuth, AI providers, all 69 integration adapters) is owner-added later — see `docs/USER_API_SETUP_GUIDE.md` per integration. Never send keys/tokens/passwords in chat. |

## 10. What was NOT done / NOT claimed

- No live Supabase/Stripe/LinkedIn/Google verification (no credentials, no live DB access from here).
- No platform submission or approval (Meta Muse, OpenAI ChatGPT, Anthropic Claude, Zapier, n8n) — "Not submitted" is stated in the UI and docs.
- No LinkedIn automation of any kind; no scraping or ToS-evading technique.
- No screenshots were fabricated (no Chromium/Playwright in this VM; the live browser cannot save PNGs into the repo). Rendered-browser checks of key pages after deploy are still needed.
- No pricing or commercial decision was invented; the flat catalog is preserved as the interim source of truth.
- `docs/audit/` (the 2026-12-02 audit) is preserved untouched, including its now-stale 06:00 cron references — it is a historical record, not a live doc.

## 11. Delivery

- Baseline: `3a39839`. Repair commits: listed in §12 (commit hashes + remote HEAD verification).
- Test suite: 224 files / 2,293 tests → **251 files / 2,573 tests, 0 failed**.
- `tsc --noEmit`: clean. `npm run build`: pass. `npm run lint`: exit 0 (3 pre-existing warnings).
- Docs: `docs/USER_API_SETUP_GUIDE.md` (new, 1,020 lines, all 108 env vars, 83 registry entries), `docs/REPAIR_ISSUE_INVENTORY.md` (all 124 issues with final statuses), this report.
- **Final verdict: CONDITIONALLY READY.** The code is fixed, tested and green. The product is NOT production-ready until §9 items 1–4 are done by the owner, and it must never be sold as a LinkedIn automation SaaS.

## 12. Commits pushed

All commits are on `main` of `zakariaalammithu/NxtSend` (pushed with the v2 deploy key; remote HEAD verified after pushing — see below):

| Commit | Message |
|---|---|
| `c7ce0402ff39243e7246208dad008aaec6e17f99` | fix(security): close plan self-upgrade, suspension bypass; Zod validation on 112 routes; webhook secret encryption |
| `5ae7196ce3c32376f93f84629af4b5cdc093a534` | fix(linkedin): blocked-state executor — never silently consume LinkedIn steps |
| `084070d2da70ac31b179a0375001a1a92b7e51aa` | fix(workflows): atomic job claiming, transactional step replace, server pagination, inbox/analytics fixes |
| `339b441090d4a66ce85c8f9a229a05e4987b0987` | fix(team-billing): real workspace/team/admin, billing and marketing truth |
| `80a0a1b4ecbfe783d3f94dc7307cc56bcc45b30d` | fix(platform): SSRF guard, CSP, adapter probes, draft/launch endpoints, CI, marketplace copy |
| `71104085cf49ffb375e2023314fca9f8bf691f60` | docs: setup guide, final readiness report, issue inventory, audit record |

Remote HEAD was verified after each push (`git ls-remote origin main` equal to local HEAD at push time). The docs commit above is `7110408`; the follow-up commit recording these hashes is the HEAD at delivery — see the delivery message for its hash and the final `ls-remote` verification.
