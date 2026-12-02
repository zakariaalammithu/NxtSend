# NxtSend — Feature Inventory

**Audited commit:** `3a39839` — 2026-12-02. Status taxonomy: PASS / PARTIAL / FAIL / MISSING / NOT TESTABLE / BLOCKED.
Every row cites file + line, route, migration, or an observed live page. "Evidence" is code-level unless marked "live".

## 1. LinkedIn accounts

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Connect a LinkedIn account (OAuth) | MISSING | No LinkedIn OAuth route/callback exists; OAuth connections enumerate only google/microsoft (migration 014) | OAuth flow or approved vendor | P0 |
| LinkedIn session / expiry / re-auth | MISSING | No session storage or refresh for LinkedIn | As above | P0 |
| Account verification / health | MISSING | No health check for LinkedIn accounts; `connected_account_provider_health` (migration 013) covers other providers | Health probes + UI | P1 |
| Multi-account / switching | MISSING | No LinkedIn account records exist to switch between | Account model + switcher | P0 |
| Disconnect / delete LinkedIn account | MISSING | Nothing to disconnect | As above | P0 |
| Workspace assignment of accounts | MISSING | No LinkedIn account → workspace link | As above | P1 |
| Dashboard fields (profile, status, limits, usage, last sync, errors) | MISSING | No LinkedIn account data to display | As above | P1 |
| LinkedIn adapter (any provider) | FAIL | `createLinkedInAdapter()` always returns `NotConfiguredLinkedInAdapter` — `src/lib/linkedin/index.ts:40-42` | Authorized provider integration | P0 |

## 2. Campaigns

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Create campaign (name/type/account/leads/CSV/scheduling) | PARTIAL | Lifecycle CRUD real; launch validates name + ≥1 step only; no account exists to attach | Validation, account binding | P1 |
| Edit / duplicate / delete / pause / resume / archive / clone | PARTIAL | CRUD + pause/resume/archive real; campaign detail page has **no Delete/Duplicate buttons** and no live run/status | Detail-page actions, live status | P1 |
| Preview | PARTIAL | Preview exists in builder; no live run/status on detail page | Live status | P2 |
| History | PARTIAL | Campaign activity table exists (migration 003); no per-campaign history UI surfaced | History UI | P2 |
| Execution engine (email steps) | PASS | Executor processes email steps; dedupe via unique `(enrollment_id, step_order)` claim | — | — |
| Execution engine (LinkedIn steps) | FAIL | Every LinkedIn step recorded `skipped`, enrollment advanced, step permanently consumed — `src/lib/executor/core.ts:384-396, 596-610` | Provider or stop consuming skipped steps | P0 |
| Queue / jobs | PARTIAL | One daily cron only (`vercel.json`, `0 6 * * *` → `/api/jobs/run`); 25 jobs/tick, sequential, non-atomic claiming, no `maxDuration` | Real queue (see `API_BACKEND_AUDIT.md`) | P1 |
| Retry / failure recovery | PARTIAL | Retry exists for email steps; no automated error recovery; `webhook_retry` handler never enqueued (dead code) | Recovery + dead-code removal | P2 |
| Dedupe | PASS | Unique `(enrollment_id, step_order)` claim | — | — |
| Concurrency | PARTIAL | Sequential execution; no concurrency control documented | Concurrency design | P2 |
| Account / campaign / daily limits | FAIL | Warm-up/safety gates vacuous in production — live counters count only `status='sent'`, which can never occur for LinkedIn | Real counters | P0 |
| Working hours / weekdays / weekends | PARTIAL | Working hours exist but UTC-only; no workspace timezone | Timezone support | P1 |
| Timezone-aware sending | MISSING | Sold on pricing page + homepage ("Sending in the prospect's time zone"); UTC-only in code | Timezone-aware scheduler | P1 |
| Completion logic | PASS | Completion logic real (worker 2) | — | — |
| Timezone (campaign dates) | PARTIAL | Dates stored; no workspace timezone; UTC-only working hours | Timezone support | P1 |

## 3. Sequence builder

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Step types: connect / message / follow-up / wait | PARTIAL | Step types exist in schema/UI; LinkedIn ones skip at runtime; email ones execute | LinkedIn provider | P0 |
| Step types: branch / reply-detection / stop-on-reply / stop-on-acceptance | FAIL | Condition branches are UI-only — executor: "Step conditions beyond the executor's stop rules are not evaluated" | Runtime condition evaluation | P1 |
| Step types: status / tag / assign / webhook / custom | PARTIAL | Schema/UI presence varies; webhook step has no delivery path (retry handler dead) | Runtime support | P2 |
| Add / delete / edit / duplicate / insert step | PASS | Builder UI supports these operations | — | — |
| Reorder (drag-drop) | MISSING | No drag-drop reorder | DnD reorder | P2 |
| Validation | FAIL | No missing-variable validation — `{{frist_name}}` ships literally; 250-char note limit measures the unrendered template | Variable validation + rendered-length check | P1 |
| Unsaved-changes warning | PARTIAL | Present in builder (worker 2); not verified on all edit surfaces | Verify coverage | P3 |
| Publish flow | MISSING | No publish flow; launch validates name + ≥1 step only | Publish/draft states | P2 |
| Version history | MISSING | `replaceCampaignSteps` is destructive and non-transactional, no version history | Versioned steps + transactions | P1 |
| Personalisation variables + fallbacks | PARTIAL | Variables render for email; no fallback validation; typos ship literally | Fallbacks + validation | P1 |
| Runtime compatibility (variables in all step types) | PARTIAL | Email steps render; LinkedIn steps never run so compatibility is unproven | Provider + render tests | P1 |

## 4. LinkedIn automation features (summary — detail in `LINKEDIN_AUTOMATION_GAP_ANALYSIS.md`)

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| LinkedIn / Sales Navigator search, search-URL import | MISSING | No search integration; sold on pricing page | Authorized data source | P0 |
| Lead discovery / filters / pagination / dedupe / enrichment | MISSING | No LinkedIn-side discovery; CSV import is the only lead source | As above | P0 |
| Connection invite / tracking / acceptance / failure / dedupe / cancellation | MISSING | No invite endpoint; official API has none for standard developers | Provider decision | P0 |
| First message / follow-ups / templates / variables / reply detection / history / scheduling | MISSING | LinkedIn messaging unavailable; reply detection exists only for email | Provider decision | P0 |
| Profile visits, follows, endorsements | MISSING | None implemented; endorsements sold on pricing page | Provider decision | P2 |
| Post likes / comments | MISSING | The one officially-supported action (`w_member_social` like/comment) is also unimplemented | Implement via official API | P1 |
| Event / group discovery | MISSING | Sold on pricing page ("Event participant lists", "Members of LinkedIn groups") | Provider decision | P2 |
| InMails | MISSING | Sold on pricing page; no InMail capability | Provider decision | P2 |
| Rented profiles / avatars | MISSING | Sold ($387/profile/mo, 3 included); no profile inventory or provisioning in code | Business + provider decision | P0 |
| Proxies / region-matched IPs | MISSING | Sold on pricing page; no proxy config in code | Provider decision | P2 |
| Voice / video messages | MISSING | Sold on pricing page; voice notes exist only as email attachments | Provider decision | P2 |

## 5. Lead management

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Create / list / delete leads | PASS | UI create/list/delete work (worker 4) | — | — |
| Edit lead / lead detail page | MISSING | No edit/detail UI | Detail + edit UI | P1 |
| Bulk operations (edit / tag / assign) | PARTIAL | Bulk delete exists (no confirmation); no bulk edit/tag/assign | Bulk edit/tag/assign + confirmations | P1 |
| CSV import / export | PARTIAL | CSV import exists; export not verified as a full feature | Verify export | P2 |
| Search / filter / sort / pagination | PARTIAL | Search/filter exist client-side; **no server-side pagination or sorting**; dead `companyFilter` state | Server-side paging/sorting | P1 |
| Profile / company / contact fields | PARTIAL | Core fields exist; `custom_fields` exists in schema but has **no UI** | Custom-fields UI | P2 |
| Tags | PARTIAL | Tags exist; bulk tagging missing | Bulk tag | P2 |
| Source / status / assignment / ownership | PARTIAL | Source/status stored; assignment/ownership schema-only (no API/UI) | Assignment UI + API | P1 |
| Notes / activity / history | MISSING | No notes/activity/history on leads | Activity timeline | P1 |
| Dedupe / merge | PARTIAL | Detection only; **no merge** | Merge flow | P1 |
| Saved filters / smart lists | MISSING | None | Saved filters | P2 |
| Unbounded reads | FAIL | `listLeads` has no limit; stats `.limit(5000)`; inbox messages unbounded | Pagination + limits | P1 |

## 6. Inbox

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Unified / multi-account inbox | PARTIAL | Inbox UI exists; multi-account is moot (no LinkedIn accounts); LinkedIn replies refused 422 `linkedin_unavailable` | Provider + reply path | P0 |
| Conversation list / search | PARTIAL | List + search exist; no realtime/polling | Realtime or polling | P1 |
| Message history (incoming/outgoing) | PARTIAL | History renders; timestamps date-only, no time/timezone | Timestamp + timezone fix | P2 |
| Reply detection | PARTIAL | Works for email; LinkedIn reply detection impossible without provider | Provider | P0 |
| Read / unread | PARTIAL | Read/unread exists; unread-count fetch failure silently renders "0" | Error handling | P2 |
| Assignment / labels / archive | MISSING | Schema-only; no API/UI | Assignment/labels/archive UI + API | P1 |
| Lead panel | PARTIAL | Lead panel exists (worker 4) | — | — |
| Templates | PARTIAL | Templates exist for email | LinkedIn templates moot | P2 |
| Drafts | FAIL | Drafts do not persist | Draft persistence | P1 |
| Follow-up reminders | PARTIAL | Reminders exist; scheduled replies can be **up to ~24h late** (only daily 06:00 cron) | More frequent scheduler | P1 |
| Real-time sync (backend) | FAIL | No realtime/polling; **demo-mode inbox is split-brained** (server process memory vs browser localStorage) | Realtime + single source of truth | P1 |
| Pagination | MISSING | No pagination in inbox | Pagination | P2 |
| Status | PARTIAL | Status exists on conversations | — | — |

## 7. Analytics

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Campaign metrics: leads, invites sent/accepted, acceptance rate | PARTIAL | Leads counted; `accepted` is **always null** (no LinkedIn data) | Provider | P0 |
| Messages, replies, reply rate | PARTIAL | Email messages/replies computed; LinkedIn side empty | Provider | P0 |
| Interested (metric) | MISSING | No "interested" metric exists anywhere | Reply classification | P1 |
| Completion / failed / pending | PARTIAL | Computed but **not displayed** | Display | P2 |
| Account analytics | PARTIAL | Per-account analytics exist for email; LinkedIn empty | Provider | P1 |
| Lead analytics | PARTIAL | Basic lead counts; multi-campaign leads **double-counted** | Correct counting | P1 |
| Reporting filters (date/campaign/account/workspace) | MISSING | No analytics filters | Filters | P1 |
| Export CSV / Excel / PDF | MISSING | No analytics export | Export | P2 |
| Scheduled reports | MISSING | None | Scheduled reports | P3 |
| Accuracy | FAIL | Silent truncation caps (1000/200/5000); double-counting; hardcoded unverified "2.8x higher reply rates" tip on dashboard | Fix caps/counting; remove unverified claim | P1 |
| Analytics page interactivity | FAIL | Analytics page has **zero interactive elements** and no retry on load failure | Interactive page + retry | P2 |

## 8. Workspace / team / users

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Registration / login / logout | PASS | Supabase Auth; `signUp` with `full_name`, verification notice path — `src/app/(auth)/signup/SignupForm.tsx:145-175` | — | — |
| Password reset | PASS | `resetPasswordForEmail` → `/reset-password` — `ForgotPasswordForm.tsx:49-56` | — | — |
| Email verification | NOT TESTABLE | Supabase project setting ("Confirm email"); no code can prove the live setting — `SETUP.md:73,563` | Verify live setting | P1 |
| Google login | PASS | Live Supabase OAuth with PKCE; disabled honestly when unconfigured — `ContinueWithGoogleButton.tsx:88-118` | Verify provider enabled live | P1 |
| Profile | PASS | Profile edit via `profiles` (column-restricted updates) | — | — |
| Workspace create | MISSING | No workspace-create API/route | Create flow | P0 |
| Workspace switch | MISSING | No switch UI; sidebar hardcodes `"Alex Vance's Workspace"`; `resolveWorkspaceId()` picks first membership with `limit(1)`, no ordering — `src/lib/data/workspace.ts:20-51` | Switcher + deterministic resolution | P0 |
| Invitations (team) | FAIL | Invite only appends to React state; no `workspace_members` insert anywhere in `src/` | Real invite flow | P0 |
| Members list | FAIL | Team tab hardcodes 3 fake members (Alex Vance / Sarah Jenkins / David Zhao) — `settings/page.tsx:23` | Real member list | P0 |
| Remove member | FAIL | Local-state only | Real removal | P0 |
| Roles: Owner / Admin / Member | PASS | Only 3 workspace roles exist (`001` CHECK constraint) | — | — |
| Roles: Manager / Viewer | MISSING | Do not exist anywhere in code — `src/types/index.ts:10,29-36` | Role model extension | P1 |
| Permissions / RBAC in workspace | FAIL | Any member can delete campaigns/leads and safety settings; only integrations + `workspace_members` role-gated in RLS | Per-module permission checks | P0 |
| Ownership transfer | MISSING | No transfer flow | Transfer flow | P2 |
| Workspace deletion | FAIL | "Permanently Delete" confirm button just closes the modal (worker 7/8) | Real deletion | P1 |
| Recovery | MISSING | No workspace recovery | Recovery flow | P3 |
| Sessions | PARTIAL | Supabase sessions; no session list/revocation UI; suspension unenforced for live sessions (see §11) | Session management | P1 |
| Cross-workspace isolation | PASS | No API route trusts client-supplied `workspace_id` (grep over 318 routes); RLS membership-scoped — conditional on migrations applied live (NOT TESTABLE) | Verify live | P0 |

## 9. Subscription / billing / usage

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Plans (Free/Starter $49/Growth $149/Agency $299 flat) | PASS | Single catalog — `src/lib/billing/plans.ts:38-94`; limits: free 500 leads/3 campaigns/1 account/1k emails·mo; agency 100k/999/50/1M | — | — |
| Per-seat pricing ($49/seat, Agency $499/20 seats, Avatar $387) | FAIL | Marketing sells per-seat; in-app catalog is flat. Mismatch documented, unresolved — `plans.ts:1-17` header; `pricing/page.tsx:20,26` | Reconcile pricing models | P0 |
| 14-day free trial | FAIL | Advertised on homepage + pricing + signup; **no `trial_period_days`/`trial_end`/trial clock anywhere** in `src/` or `supabase/`; signup creates no subscription row | Implement trial or remove claim | P0 |
| Checkout | PASS | Session-authenticated, workspace server-resolved, free rejected (400), duplicate guard 409 — `src/app/api/billing/checkout/route.ts:102-158` | — | — |
| Stripe webhook | PASS | Signature verification, idempotency via `billing_events`, failures to `billing_webhook_failures` (migration 017) — `src/lib/billing/webhook.ts:1-314` | — | — |
| Renewal / cancellation / upgrade / downgrade | PASS | Delegated to Stripe Customer Portal; no in-app plan-change API — `portal/route.ts` | — | — |
| Invoices / payment history | PASS | Read live from Stripe (max 12, hosted URLs) — `invoices/route.ts` | — | — |
| Usage tracking | PASS | Rollup writes `usage_records`; display entitlement-aware — `src/lib/data/usage.ts` | — | — |
| Limit enforcement: emailsPerMonth | PASS | Hard-enforced in executor — `src/lib/executor/core.ts:649` | — | — |
| Limit enforcement: leads / campaigns / accounts | FAIL | Measured and flagged only; no `checkLimit` call in any create/import path — `credit-rules/page.tsx:106-112` admits it | Enforce at create/import | P0 |
| Limit enforcement: members / integrations / features | MISSING | No limits at all; `PlanLimit` has only 4 fields — `src/lib/utils.ts:156-180` | Define + enforce | P2 |
| Trial expiry / grace period | PARTIAL | `past_due` → paid plan until `current_period_end` (dunning grace) — `entitlement.ts:75-127`; no trial expiry (no trial) | Trial implementation | P0 |
| Plan self-upgrade bypass | FAIL | `workspaces` UPDATE policy has no WITH CHECK; entitlement falls back to `workspaces.plan` — `001:293-297`, `entitlement.ts:130-150` | WITH CHECK / drop fallback | P0 |

## 10. Admin panel

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Admin auth / gating | PASS | `requireAdminApi()` role from `profiles` row; 503 demo / 401 / 403 — `src/lib/admin/server-auth.ts:30-118` | — | — |
| Overview (users/workspaces/subscriptions) | PASS | Real service-role aggregates — `src/app/api/admin/overview/route.ts:17-60` | — | — |
| User list / search / filter | PASS | Service-role read — `records.ts:20-55` | — | — |
| Suspend / activate users | PARTIAL | Works at login/callback; **does not stop existing sessions** (see §11) — `users/status/route.ts:30-120` | Session enforcement | P0 |
| Change user role / promote admin | FAIL | Local-state only; no API route — `admin/users/page.tsx:72-81` | Role-change API | P1 |
| Workspace management | MISSING | No admin page/route lists, edits, suspends, deletes, or transfers workspaces | Admin workspace tools | P1 |
| Subscription / plan management | PARTIAL | Read-only overview; no admin grant/change/cancel/refund | Admin plan actions | P1 |
| Usage / account / campaign / integration monitoring | PASS | Cross-workspace read-only routes after admin gate; provider disable super_admin-only | — | — |
| Audit logs | PASS | Real `audit_logs` table; writes from bootstrap, user-status, settings, support, hub | — | — |
| API / error log viewer | MISSING | No dedicated API-request or application-error log viewer; `billing_webhook_failures` has no admin page | Log viewer | P2 |
| Login history / session management | MISSING | No table/field/page/API; Supabase `auth.admin` never used to sign a user out | Login history + revocation | P1 |
| Per-user activity timeline | MISSING | Audit log covers admin actions only; no per-user timeline | Activity timeline | P2 |
| Platform settings | PASS | Persists to `admin_settings` (migration 007) with audit — `settings/route.ts:25-70` | — | — |
| Signups-closed flag | PARTIAL | UI/operational gate only; crafted direct OAuth start cannot be stopped by it — `SignupForm.tsx:200-215` | Hard stop in Supabase | P2 |
| Feature flags | MISSING | Deliberately removed; no flag system exists — `settings/page.tsx:28-33` | Flag system (if wanted) | P3 |
| System health / diagnostics / queue | PASS | Real DB probe + aggregation — `platform-server.ts:1029-1062`, `health-core.ts` | — | — |
| Support (inbox, knowledge, agents, saved replies) | PASS | Separate permission model — `src/lib/support/permissions.ts` | — | — |
| Integration Hub (credential reveal, checklists) | PASS | Audit-before-decrypt, refused in demo — `route-helpers.ts: resolveHubGate` | — | — |
| Revenue card | FAIL | Admin revenue card hardcoded `$0` (worker 7/8) | Wire to real revenue | P2 |
| Notifications / submissions / deliverability / emergency | PASS | Present as gated admin routes/pages (spot-checked, not line-audited) | Line audit | P3 |

## 11. Authentication & security (summary — detail in `DATABASE_SECURITY_AUDIT.md`)

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Supabase clients / demo-mode derivation | PASS | Clients return `null` on missing/placeholder keys; demo derived identically in all layers — `client.ts:13-35`, `mode.ts:42-56` | — | — |
| Service-role hygiene | PASS | `createAdminClient()` server-only, no token persistence — `server.ts:60-89` | — | — |
| Open-redirect / error reflection | PASS | Redirect target sanitised; raw provider errors never reflected — `oauth.ts:40-63` | — | — |
| Suspension enforcement | FAIL | Middleware + `getCurrentUser()` never check `profiles.status`; RLS never references it | Status check in middleware + RLS | P0 |
| Login/signup/reset rate limiting / CAPTCHA | PARTIAL | None app-level; Supabase built-ins only (NOT TESTABLE) | App-level limits / CAPTCHA | P1 |
| Profile privilege escalation | PASS | 001 hole closed in 002 (WITH CHECK + column grants + trigger); `handle_new_user()` always `role='user'` | — | — |
| Bootstrap super_admin | PASS | Constant-time secret compare, placeholder rejected, one-time rule, rate limit 5/10 min — `bootstrap/route.ts:24-55, 99-175` | Remove secret after use | P2 |
| Demo-mode admin APIs | PARTIAL | `resolveAdminGate()` returns demo mode with no session check; all `platform-server` admin routes serve/mutate the in-process demo store — `platform-server.ts:114-122` | Gate or document demo APIs | P1 |
| Mailbox OAuth role check | PARTIAL | Connect/callback require session but **no workspace-role check**; verify route requires owner/admin — `oauth/handlers.ts:38-75` | Add role check | P1 |
| Jobs/cron auth | PASS | `CRON_SECRET` constant-time compare; refuse when unset — `jobs/run/route.ts:17-54` | — | — |
| REST v1 auth | PASS | `withRestRoute` → `resolveRestContext` (API-key/OAuth, tier read/write, demo refused 503) | — | — |
| CSRF / CSP | FAIL | No CSRF checks; no CSP header | Add both | P1 |
| Input validation (API) | FAIL | zod in 9 client-side forms and **0 of 318 API routes** | Server-side validation | P1 |
| SSRF (webhook URLs) | FAIL | Hostname-string check only; legacy validator allows any https host incl. private IPs; DNS rebinding/redirects unguarded | SSRF-safe fetch | P0 |
| Webhook secret storage | FAIL | Zapier/webhook subscription secrets stored in **plaintext** | Encrypt (TOKEN_ENCRYPTION_KEY) | P0 |
| SQL injection | PASS | No SQLi found (parameterised Supabase client) | — | — |
| Hardcoded secrets | PASS | None found | — | — |
| Secrets in logs | PASS | Config-status exposes names + booleans only, never values | — | — |
| Dependency vulnerabilities | NOT TESTABLE | `npm audit` BLOCKED (registry proxy 403) | Run `npm audit` with registry access | P1 |
| Data retention | MISSING | No retention policy | Define policy | P2 |
| RLS live application | NOT TESTABLE | Migrations applied manually via SQL Editor; repo cannot prove live state; migration 002 header: "review-verified only; it has NOT been applied to any live Supabase project from the build environment" | Apply + verify live | P0 |

## 12. Integrations (summary — detail in `INTEGRATION_GAP_ANALYSIS.md`)

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Integration Center entries | PASS | 83 entries confirmed in tree | — | — |
| Provider definitions | PASS | 69 definitions confirmed | — | — |
| Config-ready adapters | PARTIAL | **60 `adapter.ts` files found** (fresh count 2026-12-02; worker 6 reported 59) vs "64 adapters" claimed — overstates by 4–5 | Correct the claim | P2 |
| Automation-platform v1 APIs | PASS | 191 v1 routes (Zapier 26, others 33 each); 210/318 routes (66%) are the six automation-platform v1 APIs | — | — |
| Gmail / Outlook OAuth | PARTIAL | Code real but demo-blocked (`oauth_error=demo_mode`) and unconfigured | Configure + test live | P1 |
| SDKs | MISSING | No SDKs | Publish SDKs | P2 |
| API keys | PARTIAL | n8n-only | Broaden scope | P2 |
| Muse registry text | FAIL | Registry text still says "18 tools" while manifest serves 54 | Fix text | P3 |
| Weezly | BLOCKED | Code says `not_implemented`; report says BLOCKED (classification mismatch — see integration file) | Reconcile + implement or remove | P2 |
| Env parity | PASS | 108/108/108 env vars in parity | — | — |
| Provider guides | PARTIAL | 63 guides; none for Category J | Category J guides | P3 |

## 13. UI/UX (summary — detail in `UI_FUNCTIONALITY_CHECKLIST.md`)

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| Dashboard header search | FAIL | Completely dead on every page (no handler) | Wire search or remove | P1 |
| StatsCards clickable | PARTIAL | Not clickable | Make clickable or remove affordance | P3 |
| Campaign detail Delete/Duplicate | MISSING | No buttons; no live run/status | Add actions + live status | P1 |
| Lead Finder "Add to campaign" | FAIL | Only tags leads; does not enrol | Enrol or relabel | P1 |
| Analytics page | FAIL | Zero interactive elements; no retry on load failure | Rebuild interactivity | P2 |
| Settings team invite/remove; workspace delete | FAIL | Local-state-only / modal just closes | Real backend | P0 |
| Admin Users role-change/delete | FAIL | Local-state-only (suspend works) | Real API | P1 |
| Toast system | MISSING | No toast system anywhere | Add toasts | P2 |
| Pagination | MISSING | No pagination anywhere (leads, inbox, analytics) | Pagination | P1 |
| `?integration=` signup param | FAIL | Dropped by signup | Preserve param | P3 |
| Academy resource cards | FAIL | Link to `/contact` | Real resources | P3 |
| Signups-closed flag | PARTIAL | Fail-open (see §11) | Hard stop | P2 |
| Admin revenue card | FAIL | Hardcoded `$0` | Wire real data | P2 |
| Admin analytics Visitors/Sources | PARTIAL | No data source (honest explainer pages) | Wire or keep explainer | P3 |
| Unread-count failure | FAIL | Silently renders "0" on fetch failure | Error state | P2 |
| Demo Mode ("Explore Demo as Alex Vance") | PASS | Demo flows work via localStorage (campaigns work in demo) | — | — |
| Responsive / mobile / a11y / keyboard | NOT TESTABLE | Not assessed in this audit (no rendered-browser run) | Browser-task audit | P2 |

## 14. Backend / performance / testing (summary — detail in `API_BACKEND_AUDIT.md` / `TEST_RESULTS.md`)

| Feature | Status | Evidence | Missing work | Priority |
|---|---|---|---|---|
| API routes (318) | PASS | Counted 2026-12-02; no top-level `/api/campaigns`, `/api/leads`, `/api/accounts` — core writes go direct browser → Supabase (RLS) or localStorage in demo | Consider API layer for core writes | P2 |
| Transactions / RPC | MISSING | Zero database transactions/RPC anywhere | Add transactions (esp. step replace) | P1 |
| Real queue | MISSING | No queue; 25 jobs/tick sequential | Queue (pgmq / BullMQ / etc.) | P1 |
| Caching / Redis / Realtime | MISSING | No shared cache, no Redis, no Realtime subscriptions | Add caching + Realtime | P1 |
| Rate limiting | PARTIAL | In-memory per-instance only; REST/MCP/support routes only | Shared rate limiting | P1 |
| Dead code | FAIL | `usage_rollup` + generic `webhook_retry` handlers never enqueued | Remove or wire | P3 |
| Executor N+1 | FAIL | ~6 sequential queries × 200 enrollments | Batch queries | P1 |
| Silent fail-open safety reads | FAIL | `.catch(()=>null)` on safety reads | Fail-closed safety reads | P1 |
| CI / coverage / E2E | MISSING | No CI, no coverage thresholds, no E2E framework | Add CI + tests | P0 |
| Monitoring / alerting | MISSING | None | Add monitoring | P1 |
| Page load / API times | NOT TESTABLE | No live environment measured | Measure live | P2 |
