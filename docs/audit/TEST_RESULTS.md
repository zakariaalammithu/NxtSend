# NxtSend — Test Results

**Audited commit:** `3a39839` — 2026-12-02.
**Status taxonomy:** PASS / PARTIAL / FAIL / MISSING / NOT TESTABLE / BLOCKED.
**Rule applied throughout:** where API credentials are unavailable, the status is NOT TESTABLE, never PASS. This file distinguishes sharply between what was **actually executed** and what was **inspected** (static analysis).

## 1. What was actually executed

| # | Test / check | How executed | Result | Evidence |
|---|---|---|---|---|
| T1 | Sync check — working tree clean, HEAD = `origin/main` | `git status`, `git fetch origin`, `git log -1` | PASS | HEAD `3a3983944f1dc562c00efa4c63198c88e460faea`; tree clean. `git fetch` printed the known flaky-proxy access warning, but `origin/main` already equalled local HEAD, so nothing was missed. |
| T2 | Migration inventory | `ls supabase/migrations/` | PASS | 33 files: `001–031, 036, 038`; `032–035, 037` absent — as briefed. |
| T3 | API route count | `find src/app/api -name route.ts \| wc -l` | PASS | **318 routes** |
| T4 | Adapter file count | `find src -name adapter.ts \| wc -l` | PASS (with note) | **60 files**; worker 6 reported 59 — difference of one file, unexamined. Either way the "64 adapters" claim overstates by ≥4. |
| T5 | LinkedIn adapter behaviour | Read `src/lib/linkedin/index.ts:40-42` | FAIL (product) | `createLinkedInAdapter()` always returns `NotConfiguredLinkedInAdapter` |
| T6 | Executor LinkedIn skip path | Read `src/lib/executor/core.ts:384-396, 596-610` + grep `skipped` | FAIL (product) | Steps recorded `skipped`, enrollment advanced, step consumed |
| T7 | `workspaces` UPDATE policy | Read `supabase/migrations/001_initial_schema.sql:293-297` | FAIL (product) | No WITH CHECK, no column restriction |
| T8 | Trial implementation search | `grep -rn trial_period_days\|trial_end src/ supabase/` | FAIL (product) | **Zero hits** — no trial exists |
| T9 | `checkLimit` call sites | `grep -rn checkLimit src/` | FAIL (product) | Only executor (emails), jobs rollup (flagging), usage display — no create/import path calls it |
| T10 | Live homepage text fetch | `browser.open https://nxtsend.com` (crawled 2026-12-02 17:02 UTC) | PASS (fetch) / FAIL (claims) | Page loads; claims "Free for 14 days", "Run inbound and outbound campaigns", rented avatars, A/B testing — all contradicted by code |
| T11 | Live pricing text fetch | `browser.open https://nxtsend.com/pricing` (crawled 2026-12-02 17:02 UTC) | PASS (fetch) / FAIL (claims) | Page loads; $49/seat, $387 avatar, Agency $499/20 seats, 200/week invites, Sales Navigator, InMails, voice/video, A/B testing, white-label — none delivered in code |
| T12 | Competitor public pages | `browser` fetches of HeyReach / Aimfox / Closely / Flow AI public pages (2026-12-02) | PASS | HeyReach $79/sender/mo; Aimfox $69/seat/mo (live page; older reviews quote $49); Closely $65/$159/$259; Flow AI free/$79/$159; NxtSend $49/seat, Agency $499, Avatar $387 |
| T13 | Official LinkedIn API docs | Microsoft Learn fetches (2026-12-02) | PASS | `POST /v2/invitations` + `/v2/messages` under closed Compliance programme ("Closed… may not be requested"); open permissions only `profile`, `email`, `w_member_social` |
| T14 | Worker-report status tally | `grep -oE '\| (PASS\|PARTIAL\|FAIL\|MISSING\|NOT TESTABLE\|BLOCKED) \|'` over 10 worker reports | PASS | 309 classified findings: 171 PASS / 87 PARTIAL / 21 FAIL / 19 MISSING / 9 NOT TESTABLE / 2 BLOCKED (counted minimums — narrative findings excluded) |
| T15 | `npm audit` | Attempted by worker 5 | BLOCKED | Registry proxy 403 — dependency vulnerabilities unassessed |

## 2. What was inspected (static analysis — not executed)

| # | Area | Method | Coverage |
|---|---|---|---|
| S1 | Backend / architecture / jobs / performance | Full read of executor, jobs, routes, config | High — 1,204 files in `src/` inventoried |
| S2 | Campaigns & sequences | Executor + builder + lifecycle read in full | High |
| S3 | LinkedIn automation feasibility | Code + official docs (T13) | High |
| S4 | Leads / inbox / analytics | UI + schema + API traced | High |
| S5 | Security & database | All 33 migrations + RLS + auth + routes read | High |
| S6 | Integration ecosystem | Entries/definitions/adapters/routes/env/guides counted | High (structural); per-provider depth not line-audited |
| S7 | UI tracing — core product pages | Button-to-backend tracing | High |
| S8 | UI tracing — platform pages | Button-to-backend tracing | High |
| S9 | Competitor comparison | Public pages (T12) | High |
| S10 | Auth / workspace / RBAC / billing / admin | Full billing lib, all 318 routes grepped for client `workspace_id`, admin gates verified | High; some secondary admin pages inventoried, not line-audited |

## 3. Test inventory — what exists in the repo

| Area | Status | Evidence |
|---|---|---|
| Unit tests | MISSING (no suite found by workers) | No test runner / coverage configuration identified |
| Integration tests | MISSING | None identified |
| E2E framework | MISSING | No E2E framework |
| CI | MISSING | No CI configuration |
| Coverage thresholds | MISSING | None |
| `npm audit` | BLOCKED | T15 — registry proxy 403 |
| Build verification (`next build`) | NOT TESTABLE | Not run in this audit; no live env. The last known good deploy is buildId `BAaomykL5AuHSrZJB-y9C` (2026-11-18) — predates this audit and does not verify commit `3a39839`. |

**Honest statement:** no test suite was executed in this audit because no runnable suite was found, and no build was run. The audit is therefore a **static + documentary audit**, not a dynamic test campaign. Any claim of "verified working" in this report set means "verified in code (and, where stated, on the live marketing pages by text fetch)" — not "verified by running the feature".

## 4. What was NOT tested (and why)

| Item | Reason | Status |
|---|---|---|
| Rendered-browser Demo Mode ("Explore Demo as Alex Vance") | A subagent cannot launch a live browser | NOT TESTABLE — parent agent must arrange a browser-task delegation |
| Live Supabase behaviour (RLS, auth, email confirmation, Google provider) | No live credentials | NOT TESTABLE |
| Live Stripe checkout / webhook delivery | No live credentials | NOT TESTABLE |
| Live Gmail/Outlook OAuth | Unconfigured + demo-blocked | NOT TESTABLE |
| Live LinkedIn behaviour | No provider exists | NOT TESTABLE (and MISSING in code) |
| Load / performance measurement | No live environment | NOT TESTABLE |
| Responsive / mobile / accessibility / keyboard | No rendered-browser run | NOT TESTABLE |
| `npm audit` | Registry proxy 403 | BLOCKED |
| Per-provider integration depth (all 69) | Structural verification only; line audit of all 69 was out of scope for the worker's pass | PARTIAL coverage — see `INTEGRATION_GAP_ANALYSIS.md` §2 |
| Secondary admin pages (deliverability, emergency, notifications, submissions detail) | Inventoried, not line-audited | PARTIAL coverage |

## 5. Discrepancy note (deliverables)

The task text says "exactly these 9 files" but enumerates 10 deliverables. **All 10 were produced** under `docs/audit/`; the count discrepancy is recorded here and in `NXTSEND_COMPLETE_READINESS_AUDIT.md` §10. Nothing was omitted to force the count to 9.

## 6. Worker evidence

The 10 full worker reports (the primary evidence base for this audit set) are saved at:
`~/workspace/agents/e60cce7e-99a8-4f34-9283-dd2a92896ed1/subagent-output/`
(10 files, one per worker: `65cd82be` auth/workspace/billing/admin; `929d44ee` LinkedIn feasibility; `987634f4` UI platform pages; `a3bddb2e` leads/inbox/analytics; `a4695c5d` security/database; `af6e2de3` campaigns/sequences; `b2a5ba67` backend/jobs/performance; `b4c9bd91` UI core pages; `c649907d` competitors; `e0c12f38` integrations.)
