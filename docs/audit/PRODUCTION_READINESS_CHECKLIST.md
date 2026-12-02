# NxtSend — Production Readiness Checklist

**Audited commit:** `3a39839` — 2026-12-02.
**How to read:** each item is Ready / Not ready / Not verifiable, with the evidence. An item is "Ready" only where the code (or an executed check) proves it; marketing claims, unapplied migrations, and unconfigured providers never count as Ready.

## 1. Core product — can it do what it sells?

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 1.1 | LinkedIn connection invitations send | ❌ Not ready | No adapter; executor skips — `src/lib/linkedin/index.ts:40-42`, `src/lib/executor/core.ts:596-610` |
| 1.2 | LinkedIn DMs send | ❌ Not ready | As 1.1; official API has no endpoint (closed Compliance programme) |
| 1.3 | LinkedIn account connect / health / switching | ❌ Not ready | No OAuth/callback/adapter; migration 014 lists google/microsoft only |
| 1.4 | Email sequences send | ✅ Ready (code) / ⚠️ Not verifiable (live) | Executor real for email; Gmail/Outlook OAuth real but demo-blocked + unconfigured |
| 1.5 | Campaign lifecycle (create/pause/resume/archive) | ✅ Ready | Lifecycle CRUD real |
| 1.6 | Sequence conditions at runtime | ❌ Not ready | UI-only; executor never evaluates them |
| 1.7 | Lead management (edit/detail/merge/history) | ❌ Not ready | Create/list/delete only |
| 1.8 | Inbox (reply, realtime, assignment) | ❌ Not ready | LinkedIn replies 422; no realtime; assignment schema-only; drafts don't persist |
| 1.9 | Analytics (accurate, complete) | ❌ Not ready | `accepted` always null; no "interested"; double-counting; silent caps |
| 1.10 | A/B testing | ❌ Not ready | Sold on all plans; not implemented |
| 1.11 | AI personalisation / reply classification | ❌ Not ready | Not implemented |
| 1.12 | Team collaboration (invite/remove/switch) | ❌ Not ready | Hardcoded fake members; local-state-only invite/remove; no create/switch |
| 1.13 | Multi-workspace | ❌ Not ready | No create/switch; arbitrary first-membership resolution |
| 1.14 | White-label (Agency tier) | ❌ Not ready | Sold via marketing mockup only |
| 1.15 | Rented profiles / avatars | ❌ Not ready | No inventory/provisioning; ToS risk (see LinkedIn gap analysis) |

## 2. Billing — can it charge correctly?

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 2.1 | Checkout (no double-subscription, no client plan grant) | ✅ Ready | `checkout/route.ts:102-158` — 409 duplicate guard; plan never changed here |
| 2.2 | Stripe webhook (signature + idempotency) | ✅ Ready | `webhook.ts:1-314`; `billing_events`; failures to `billing_webhook_failures` |
| 2.3 | Renewal / cancel / upgrade / downgrade | ✅ Ready | Delegated to Stripe Customer Portal |
| 2.4 | Invoices / payment history | ✅ Ready | Read live from Stripe (max 12) |
| 2.5 | 14-day trial (as advertised) | ❌ Not ready | No `trial_period_days`/`trial_end`/trial clock anywhere |
| 2.6 | Limit enforcement (emails) | ✅ Ready | `executor/core.ts:649` |
| 2.7 | Limit enforcement (leads/campaigns/accounts) | ❌ Not ready | Measured + flagged only; no `checkLimit` in create/import paths |
| 2.8 | Limit enforcement (members/integrations/features) | ❌ Not ready | No limits exist |
| 2.9 | Plan self-upgrade blocked | ❌ Not ready | `workspaces` UPDATE policy has no WITH CHECK — P0 |
| 2.10 | Pricing consistency (marketing vs billing code) | ❌ Not ready | Per-seat ($49/seat, $499/20, $387) vs flat ($49/$149/$299) |
| 2.11 | Live Stripe verification | ⚠️ Not verifiable | No live credentials |

## 3. Auth, security & data

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 3.1 | Signup / login / logout / password reset | ✅ Ready | Supabase Auth correctly wired |
| 3.2 | Google sign-in | ✅ Ready (code) / ⚠️ Not verifiable (live) | Real PKCE OAuth; provider enablement live NOT TESTABLE |
| 3.3 | Email verification setting | ⚠️ Not verifiable | Supabase project setting |
| 3.4 | Suspension stops access | ❌ Not ready | Middleware + `getCurrentUser()` never check `profiles.status` — P0 |
| 3.5 | RLS tenant isolation (code) | ✅ Ready | Membership-scoped policies; no client `workspace_id` trusted (318 routes grepped) |
| 3.6 | RLS applied live | ⚠️ Not verifiable | Migrations applied manually; 002 header says not applied from build env |
| 3.7 | Audit-log leak (migration 021) applied live | ⚠️ Not verifiable | As 3.6 — live if 021 unapplied |
| 3.8 | SQL injection | ✅ Ready | None found |
| 3.9 | Hardcoded secrets | ✅ Ready | None found |
| 3.10 | CSRF / CSP | ❌ Not ready | Neither exists |
| 3.11 | API input validation | ❌ Not ready | zod in 0/318 API routes |
| 3.12 | SSRF protection (webhooks) | ❌ Not ready | Hostname-string check only; DNS rebinding unguarded — P0 |
| 3.13 | Webhook secrets encrypted | ❌ Not ready | Stored in plaintext — P0 |
| 3.14 | Role-based access inside workspace | ❌ Not ready | Any member can delete campaigns/leads/settings |
| 3.15 | Dependency vulnerabilities assessed | ⚠️ Not verifiable | `npm audit` BLOCKED (registry proxy 403) |
| 3.16 | Data-retention policy | ❌ Not ready | None |
| 3.17 | Rate limiting (shared, all routes) | ❌ Not ready | In-memory per-instance; REST/MCP/support only |
| 3.18 | Login rate limiting / CAPTCHA | ❌ Not ready (app-level) | Supabase built-ins only — NOT TESTABLE |

## 4. Admin & operations

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 4.1 | Admin auth gating | ✅ Ready | `requireAdminApi()` correct |
| 4.2 | User suspend/activate | ⚠️ Partial | Works at login; not for live sessions |
| 4.3 | Admin role change | ❌ Not ready | Local-state only; no API |
| 4.4 | Admin workspace management | ❌ Not ready | Does not exist |
| 4.5 | Admin plan grant/change/cancel | ❌ Not ready | Read-only |
| 4.6 | Login history / session revocation | ❌ Not ready | Does not exist |
| 4.7 | Audit logs | ✅ Ready | Real table + writes |
| 4.8 | API / error log viewer | ❌ Not ready | Does not exist |
| 4.9 | System health / queue monitoring | ✅ Ready | Real DB probe + job-runs |
| 4.10 | Feature flags | ❌ Not ready | Deliberately removed; no system |
| 4.11 | Support tooling | ✅ Ready | Permission model + inbox work |
| 4.12 | Demo-mode admin APIs authenticated | ❌ Not ready | `resolveAdminGate()` serves demo store unauthenticated |

## 5. Performance, reliability & testing

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 5.1 | Real queue (atomic claiming, retries, `maxDuration`) | ❌ Not ready | 25 jobs/tick, sequential, non-atomic |
| 5.2 | Database transactions | ❌ Not ready | Zero transactions/RPC anywhere |
| 5.3 | Server-side pagination | ❌ Not ready | None anywhere |
| 5.4 | Caching / Redis / Realtime | ❌ Not ready | None |
| 5.5 | Cron frequency adequate | ❌ Not ready | Single daily 06:00 tick; replies up to ~24h late |
| 5.6 | Monitoring / alerting | ❌ Not ready | None |
| 5.7 | CI | ❌ Not ready | None |
| 5.8 | Unit / integration / E2E tests | ❌ Not ready | No suite found |
| 5.9 | Coverage thresholds | ❌ Not ready | None |
| 5.10 | Load / performance measured | ⚠️ Not verifiable | No live environment |
| 5.11 | Dead code removed | ❌ Not ready | `usage_rollup` + `webhook_retry` handlers never enqueued |
| 5.12 | Build verified for this commit | ⚠️ Not verifiable | Last known good deploy (buildId `BAaomykL5AuHSrZJB-y9C`, 2026-11-18) predates commit `3a39839` |

## 6. Integrations

| # | Item | Verdict | Evidence |
|---|---|---|---|
| 6.1 | Integration Center (83 entries) | ✅ Ready | Confirmed in tree |
| 6.2 | Adapter count claim ("64 adapters") | ❌ Not ready | 60 files counted; overstates by ≥4 |
| 6.3 | Automation-platform v1 APIs (191 routes) | ✅ Ready | Confirmed |
| 6.4 | Gmail/Outlook live | ⚠️ Not verifiable | Code real; demo-blocked + unconfigured |
| 6.5 | Enrichment/verification providers live | ⚠️ Not verifiable | No credentials |
| 6.6 | SDKs | ❌ Not ready | None |
| 6.7 | API keys (beyond n8n) | ❌ Not ready | n8n-only |
| 6.8 | Muse registry text ("18 tools" vs 54) | ❌ Not ready | Stale copy |
| 6.9 | Weezly classification | ❌ Not ready | Code `not_implemented` vs report BLOCKED |

## 7. Go / no-go summary

| Gate | Verdict |
|---|---|
| Sell LinkedIn automation | **NO-GO** — feature does not exist; official API has no invite/DM path |
| Sell email sequencing | **CONDITIONAL GO** — code works; needs live Gmail/Outlook config + trial/limit fixes first |
| Take paying customers (any plan) | **NO-GO** — P0 billing/security fixes (§2.5–2.9, §3.4, §3.12–3.13) unresolved; marketing misrepresents the product |
| Demo / prototype use | **GO** — demo flows work; label LinkedIn features as unavailable |
| Ship P0 fixes then re-audit | **Required** — then re-run this checklist against the new HEAD |

**Counts:** Ready 15 · Partial 1 · Not ready 41 · Not verifiable 12 (from the tables above).
