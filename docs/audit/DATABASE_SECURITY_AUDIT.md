# NxtSend — Database & Security Audit

**Audited commit:** `3a39839` — 2026-12-02.
**Status taxonomy:** PASS / PARTIAL / FAIL / MISSING / NOT TESTABLE / BLOCKED.

## 0. Global caveat (applies to every RLS verdict below)

Migration `002_security_hardening.sql` states in its header that it is "review-verified only; it has NOT been applied to any live Supabase project from the build environment", and migrations are applied manually via the Supabase SQL Editor (`001_initial_schema.sql:1-4`). **Whether the live database actually has these policies is NOT TESTABLE from this repo.** No live Supabase credentials were available. Every RLS verdict below is therefore a *code-level* verdict about the SQL in the tree, not a verified live-database fact. If migration 021 was never applied live, the historical audit-log leak (§3) is still live.

## 1. Schema inventory

| Item | Fact | Evidence |
|---|---|---|
| Migrations | **33** — `001–031, 036, 038` (`032–035, 037` do not exist) | `ls supabase/migrations/` (counted 2026-12-02) |
| Tables | **57**, all with RLS enabled | Worker 5 |
| Tables with zero policies | **33** (service-role-only by design) | Worker 5 |
| LinkedIn-related tables | Executor/steps reference LinkedIn step types, but no LinkedIn account/token tables exist | Worker 5 |
| `profiles.status` | Exists; enforcement "has not shipped" (migration 002 admits it) | `002_security_hardening.sql` |

## 2. RLS & tenant isolation

| Area | Status | Evidence / notes |
|---|---|---|
| RLS enabled on all tables | PASS | 57/57 tables |
| Membership-scoped policies (campaigns/leads/messages/integrations/subscriptions/suppression) | PASS | `is_workspace_member()` / `current_user_role()` helpers; `001:263-280, 290-360` |
| Audit-log leak fix | PASS (code) / NOT TESTABLE (live) | Migration `021_audit_logs_admin_only_select.sql:19-28` — workspace members see only their workspace rows; platform admins see platform rows. Closes the 001 leak where `workspace_id IS NULL` rows were readable by any authenticated user. **Live if 021 unapplied.** |
| Audit INSERT service-role-only | PASS | Migration 002 |
| `integrations.config` restricted | PASS | Owner/admin only in 002, with redacted `integrations_status` view for members |
| `subscriptions` SELECT-only | PASS | Client cannot mutate plan/status |
| `workspaces` UPDATE policy | FAIL | `FOR UPDATE USING (owner_id = auth.uid())` with **no WITH CHECK and no column restriction** — `001:293-297`. Any owner can set own `plan='agency'` via PostgREST. 002's column-level revocation covers only `profiles`; no `GRANT/REVOKE` on `workspaces` exists in any migration. |
| `workspaces` INSERT policy | PARTIAL | `002:215-217` forces `owner_id = auth.uid()` but does not constrain `plan` (and 001's INSERT policy is `WITH CHECK (auth.uid() IS NOT NULL)` — see `001:293-297` region) |
| Role-blindness inside a workspace | FAIL | Campaigns, leads, messages, steps, enrollments: any member can select/insert/update/delete. Only integrations (owner/admin) and `workspace_members` management (owner-only) are role-gated in RLS. |
| `profiles.status` in RLS | FAIL | No RLS policy references `status` — suspension is unenforceable at the DB layer |
| No client-supplied `workspace_id` trusted | PASS | Grep over all 318 API routes: none takes `workspace_id` from body/query/params |
| Missing FKs (migration 030 tables) | FAIL | Missing foreign keys orphan encrypted credentials on workspace deletion |
| SECURITY DEFINER functions | PARTIAL | Exist without `search_path` set — search-path hijack risk |

## 3. The plan self-upgrade bypass (P0 — full chain)

1. `workspaces` UPDATE policy has no WITH CHECK / column restriction (`001:293-297`).
2. No subscription row is created at signup — only the checkout upsert (`src/app/api/billing/checkout/route.ts:141`) and the webhook upsert create one.
3. `resolveWorkspaceEntitlement()` falls back to `workspaces.plan` whenever there is no subscription row or no plan on it (`src/lib/billing/entitlement.ts:130-150`).
4. All quota consumers (executor, jobs context, usage repo) use this resolver.
5. Result: a pre-checkout workspace owner can grant themselves Agency quotas — notably the only hard-enforced quota, `emailsPerMonth` (1,000 → 1,000,000). The bypass closes only after a first checkout attempt (row then defaults to `plan='free'`).
6. Live exploit NOT TESTABLE (no live DB), but the code evidence is conclusive.

**Fix:** add `WITH CHECK (plan = OLD.plan)` and/or a column-level grant on `workspaces.plan`, or drop the `workspaces.plan` fallback in `entitlement.ts`.

## 4. Authentication & sessions

| Area | Status | Evidence / notes |
|---|---|---|
| Supabase clients | PASS | Return `null` on missing/placeholder URL or anon key — `client.ts:13-35`, `server.ts:14-50` |
| Demo-mode derivation | PASS | Identical in auth, server, and data layers — `mode.ts:42-56` |
| Service-role hygiene | PASS | `createAdminClient()`: `SUPABASE_SERVICE_ROLE_KEY`, `autoRefreshToken:false, persistSession:false`, documented server-only — `server.ts:60-89` |
| Google OAuth | PASS | Live Supabase OAuth with PKCE; disabled honestly when unconfigured — `ContinueWithGoogleButton.tsx:88-118`, `oauth.ts:1-30`. Whether the provider is enabled in the live project: NOT TESTABLE. |
| Password login / reset | PASS | `signInWithPassword`; `resetPasswordForEmail` → `/reset-password`; ≥8 chars — `LoginForm.tsx:95-130`, `ForgotPasswordForm.tsx:49-56` |
| Open redirect / error reflection | PASS | Redirect sanitised (relative-path only, no `//`/backslash/auth loops); raw provider errors never reflected — `oauth.ts:40-63` |
| Suspension — login/callback | PASS | Suspended profile → immediate `signOut()` + error — `LoginForm.tsx:117`, `auth/callback/route.ts:83-95` |
| Suspension — existing sessions | FAIL | **Neither middleware nor `getCurrentUser()`/`requireAuth()` checks `profiles.status`; RLS never references it.** A suspended user with a valid session keeps reading/writing workspace data until the session expires. The status route admits it (`users/status/route.ts:21-23`: "takes effect at next sign-in"). Only entry points check it: login, OAuth callback, `requireAdminApi`, inbox, integrations-center, AI/support handlers. |
| App-level login rate limiting / CAPTCHA | PARTIAL | None; Supabase Auth built-ins only — NOT TESTABLE |
| Profile privilege escalation | PASS | 001 hole closed in 002 (WITH CHECK + column-level grants + trigger raising on `role`/`status` change by non-service-role); `handle_new_user()` always `role='user'` — `helpers.ts:74-90, 107-126`, `002:80-121` |
| Bootstrap super_admin | PASS | Constant-time secret compare (SHA-256 + `timingSafeEqual`); placeholder secret rejected (403); per-IP rate limit 5/10 min (per-process); refuses in demo (503); promotes only an existing user; one-time rule (refuses if any `super_admin` exists) — `bootstrap/route.ts:24-55, 99-175`. Residual: rate limit keys on spoofable `x-forwarded-for`; if the first super_admin is deleted/demoted, the still-present secret could mint again (code only warns to remove it, `:196-198`). Live: NOT TESTABLE. |
| Email verification setting | NOT TESTABLE | Supabase project setting; app handles both paths — `SETUP.md:73,563` |
| Demo profile | PASS | Plain `user` (`alex@nxtsend.com`, `demo-user-001`), never admin — `helpers.ts:29-37` |
| Mailbox OAuth role check | PARTIAL | Connect/callback require a session but **no workspace-role check** — any `member` can connect a mailbox the whole workspace sends from. Verify route requires owner/admin. — `oauth/handlers.ts:38-75, 100-118` |
| Demo-mode admin APIs | PARTIAL | `resolveAdminGate()` returns demo mode with no session check — `platform-server.ts:114-122` |

## 5. Input validation, injection & web security

| Area | Status | Evidence / notes |
|---|---|---|
| SQL injection | PASS | No SQLi found (parameterised Supabase client throughout) |
| zod validation | FAIL | Used in 9 client-side forms and **0 of 318 API routes** |
| CSRF | FAIL | No CSRF checks |
| CSP header | FAIL | No CSP header |
| XSS | PARTIAL | No XSS found by workers; absence of CSP + client-side rendering of user content leaves residual risk — not proven, not excluded |
| SSRF (webhook URLs) | FAIL | Validation checks hostname string only; legacy `validateWebhookUrl` allows any https host including private IPs; DNS rebinding/redirects unguarded |
| Webhook secret storage | FAIL | Zapier/webhook subscription secrets stored in **plaintext** |
| Hardcoded secrets | PASS | None found |
| Secrets in code/logs | PASS | Config-status exposes names + booleans only; no secret values leave the server |
| File uploads | PARTIAL | Voice notes (≤5 per message, 10 MB each per ZBOM-style support spec — n/a here); upload handling was not a focus of this audit — see coverage note |
| Rate limiting | PARTIAL | In-memory per-instance only; REST/MCP/support routes only |
| Dependency vulnerabilities | NOT TESTABLE | `npm audit` **BLOCKED** (registry proxy 403) |

## 6. Data handling & retention

| Area | Status | Evidence / notes |
|---|---|---|
| Data-retention policy | MISSING | None |
| Encrypted credentials orphaned on workspace deletion | FAIL | Missing FKs (migration 030 tables) |
| Audit logging | PASS | Real `audit_logs` table; writes from bootstrap, user-status, settings, support, hub actions |
| Login history | MISSING | No table/field/page/API; Supabase `auth.admin` never used to sign a user out |
| Per-user activity timeline | MISSING | Audit log covers admin actions only |
| Billing events | PASS | `billing_events` idempotency ledger; failures in `billing_webhook_failures` (migration 017) |

## 7. LinkedIn compliance (security angle)

| Area | Status | Evidence / notes |
|---|---|---|
| Browser automation | PASS (by absence) | No browser-automation code or dependencies anywhere — compliant by absence |
| Official LinkedIn API use | MISSING | No LinkedIn API integration at all (see `LINKEDIN_AUTOMATION_GAP_ANALYSIS.md`) |
| Credential storage for LinkedIn | MISSING | No LinkedIn credentials stored (nothing to store) |
| Account safety risk from current code | PASS | Current code cannot endanger a LinkedIn account — it never touches LinkedIn |
| Risk if automation were added via unofficial means | RISKY | Browser automation / credential login / unofficial APIs violate LinkedIn ToS and risk permanent customer account bans. See `LINKEDIN_AUTOMATION_GAP_ANALYSIS.md` §5 — do not implement without an explicit, recorded business + legal decision. |
| Rented profiles | RISKY | Profile rental violates LinkedIn ToS (account sharing / misrepresentation); legal review required before any implementation |

## 8. Security findings ranked (P0 first)

1. **P0 — `workspaces.plan` self-upgrade** (§3).
2. **P0 — Suspension does not stop existing sessions** (§4).
3. **P0 — SSRF via DNS rebinding/redirects + plaintext webhook secrets** (§5).
4. **P1 — No CSRF, no CSP, zod in 0/318 API routes.**
5. **P1 — Role-blindness inside workspaces** (§2).
6. **P1 — Any member can connect a mailbox OAuth grant** (§4).
7. **P2 — Demo-mode admin APIs unauthenticated** (§4).
8. **P2 — Migration 021 audit-log leak live if unapplied** (§0, §2).
9. **P2 — SECURITY DEFINER without `search_path`; bootstrap re-mint residual** (§2, §4).
10. **P2 — Missing FKs orphan encrypted credentials; no retention policy** (§2, §6).
