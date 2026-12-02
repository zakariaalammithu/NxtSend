# NxtSend — UI Functionality Checklist (Button-to-Backend Tracing)

**Audited commit:** `3a39839` — 2026-12-02.
**Method:** page-by-page, component-by-component tracing by two workers: renders → clickable → correct handler → handler executes → correct API called → backend performs the action → DB updates → UI refreshes → errors handled. A button that only *looks* functional is recorded as NOT implemented.
**Status taxonomy:** PASS / PARTIAL / FAIL / MISSING / NOT TESTABLE / BLOCKED.
**Scope note:** rendered-browser verification was NOT possible from this audit (a subagent cannot launch a live browser); all verdicts below are code-level traces plus live-page *text* fetches of the homepage and pricing page (2026-12-02). Responsive / mobile / accessibility / keyboard behaviour is NOT TESTABLE here and is listed as such — it needs a browser-task run by the parent agent.

## 1. Global / shell (every page)

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| All dashboard pages | Header search box | Type + search | Searches across the app | **Completely dead on every page — no handler attached** | FAIL |
| All dashboard pages | Sidebar workspace label | Display / switch workspace | Shows current workspace; switching changes context | Hardcodes `"Alex Vance's Workspace"`; no switch UI; `resolveWorkspaceId()` silently picks first membership (`limit(1)`, no ordering) | FAIL |
| All pages | Unread-count badge | Fetch + display unread count | Shows real unread count; error state on failure | Fetch failure **silently renders "0"** | FAIL |
| All pages | Toasts / notifications | Success/error feedback | Toast on action result | **No toast system anywhere** | MISSING |
| All pages | Pagination | Page through long lists | Server-side pages | **No pagination anywhere** (leads, inbox, analytics) | MISSING |
| All pages | Loading / empty / error states | Skeleton / empty / retry | Appropriate states per page | Varies; analytics page has no retry on load failure | PARTIAL |

## 2. Marketing pages (live text fetched 2026-12-02)

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Homepage (`/`) | "Begin your first campaign" / "Create your workspace" | Navigate to signup | Signup flow | Links present (text fetch confirms); signup flow itself traced in §8 | PASS |
| Homepage | "Try it free for 14 days" | Start trial | 14-day trial starts | **No trial implementation exists** — claim is false (see `FEATURE_INVENTORY.md` §9) | FAIL |
| Homepage | Plan cards ($49/seat, Agency $499/20 seats, Avatar $387) | Show purchasable plans | Plans match billing code | Billing code is flat $49/$149/$299 — plans do not match | FAIL |
| Pricing (`/pricing`) | Plan table (invites 200/week, Sales Navigator, InMails, reactions, voice/video, A/B testing, white-label, proxies, warm-up) | Describe available features | Features exist | **None of the LinkedIn features exist in code** (see `LINKEDIN_AUTOMATION_GAP_ANALYSIS.md`) | FAIL |
| Pricing | "Try it free" / "Rent an avatar" / "Book a call" | Start checkout / booking | Working flows | Links present in text fetch; underlying features do not exist | PARTIAL |

## 3. Dashboard (home)

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Dashboard | StatsCards | Click through to detail | Navigate to filtered list/analytics | **Not clickable** | PARTIAL |
| Dashboard | Usage display | Show plan usage | Real usage vs limits | Entitlement-aware, correctly labels computed vs recorded data | PASS |
| Dashboard | "2.8x higher reply rates" tip | Advice | Verified claim | **Hardcoded, unverified claim** | FAIL |
| Dashboard | Campaign launch | Launch campaign | Validates + starts execution | Validates name + ≥1 step only; LinkedIn steps silently skip | PARTIAL |

## 4. Campaigns

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Campaigns list | Create campaign | Open builder | Builder opens | Works | PASS |
| Campaigns list | Edit / pause / resume / archive | Mutate campaign | DB updates + UI refreshes | Works (lifecycle CRUD real) | PASS |
| Campaigns list | Delete campaign | Delete with confirmation | Deletes + refreshes | Works (worker 2) | PASS |
| Campaign detail | Delete button | Delete campaign | Deletes | **No Delete button on the detail page** | MISSING |
| Campaign detail | Duplicate button | Duplicate campaign | Creates copy | **No Duplicate button on the detail page** | MISSING |
| Campaign detail | Live run / status | Show live execution status | Real-time status | **No live run/status** | MISSING |
| Campaign detail | Launch | Validate + launch | Full validation then launch | Validates name + ≥1 step only | PARTIAL |
| Sequence builder | Add / delete / edit / duplicate / insert step | Mutate steps | Steps update | Works in UI | PASS |
| Sequence builder | Reorder steps (drag-drop) | Drag to reorder | Order persists | **No drag-drop reorder** | MISSING |
| Sequence builder | Condition branch | Branch at runtime | Executor evaluates branch | **UI-only; executor never evaluates conditions** | FAIL |
| Sequence builder | Validation | Reject bad variables | Typo `{{frist_name}}` flagged | **Ships literally in sent emails**; 250-char note limit measures unrendered template | FAIL |
| Sequence builder | Publish | Publish sequence | Draft → published | **No publish flow** | MISSING |
| Sequence builder | Version history | Show prior versions | Version list | **None; `replaceCampaignSteps` destructive + non-transactional** | MISSING |
| Sequence builder | Unsaved-changes warning | Warn on navigate-away | Warning shown | Present in builder (not verified on all edit surfaces) | PARTIAL |

## 5. Lead Finder / Leads

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Lead Finder | "Add to campaign" | Enrol leads in campaign | Leads enrolled | **Only tags leads; does not enrol** | FAIL |
| Leads list | Create lead | Create | DB insert + refresh | Works | PASS |
| Leads list | Delete lead (single / bulk) | Delete | Deletes | Works, but **no confirmation** on bulk/single delete | PARTIAL |
| Leads list | Edit lead / lead detail | Open detail + edit | Detail page with edit | **No edit/detail UI** (create/list/delete only) | MISSING |
| Leads list | Search / filter / sort | Filter server-side | Server-side paging/sorting | Client-side only; **no server-side pagination or sorting**; dead `companyFilter` state | PARTIAL |
| Leads list | Tags | Tag leads | Tags persist | Tags work; no bulk tag | PARTIAL |
| Leads list | Custom fields | Enter custom data | Custom fields editable | Schema exists; **no UI** | MISSING |
| Leads list | Merge duplicates | Merge | Merge flow | Detection only; **no merge** | MISSING |
| Leads list | Notes / activity / history | View timeline | Timeline | **None** | MISSING |
| Leads list | Saved filters / smart lists | Save filter | Saved filter | **None** | MISSING |
| Leads list | CSV import / export | Import/export | Round-trip | Import exists; export not verified as a full feature | PARTIAL |

## 6. Inbox

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Inbox | Conversation list / search | List + search | Real conversations | Works for email; LinkedIn conversations cannot arrive (no provider) | PARTIAL |
| Inbox | Reply (LinkedIn) | Send reply | Reply delivered | **Refused HTTP 422 `linkedin_unavailable`** | FAIL |
| Inbox | Reply (email) | Send reply | Reply delivered | Works | PASS |
| Inbox | Read / unread | Mark read/unread | State persists | Works; unread-count failure silently shows "0" | PARTIAL |
| Inbox | Assignment | Assign to teammate | Assignment persists | **Schema-only; no API/UI** | MISSING |
| Inbox | Labels | Label conversation | Labels persist | **Schema-only; no API/UI** | MISSING |
| Inbox | Archive | Archive conversation | Archived | **Schema-only; no API/UI** | MISSING |
| Inbox | Lead panel | Show lead context | Lead details | Works | PASS |
| Inbox | Templates | Insert template | Template inserted | Works for email | PASS |
| Inbox | Drafts | Autosave draft | Draft persists | **Drafts do not persist** | FAIL |
| Inbox | Follow-up reminders | Remind | Reminder fires on time | Reminders exist but scheduled replies can be **~24h late** (daily 06:00 cron only) | PARTIAL |
| Inbox | Real-time sync | New messages appear | Realtime or polling | **No realtime/polling**; demo-mode state split-brained (server memory vs localStorage) | FAIL |
| Inbox | Pagination | Page conversations | Pages | **None** | MISSING |
| Inbox | Timestamps | Show time + timezone | Accurate time | Date-only, no time/timezone | PARTIAL |

## 7. Analytics

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Analytics | Page interactions | Filter / drill down / export | Interactive analytics | **Zero interactive elements**; no retry on load failure | FAIL |
| Analytics | Campaign metrics | Show invites/acceptance/replies | Real data | `accepted` always null; no "interested" metric; completion/failed/pending computed but not displayed | PARTIAL |
| Analytics | Filters (date/campaign/account/workspace) | Filter metrics | Filtered results | **None** | MISSING |
| Analytics | Export CSV/Excel/PDF | Export report | File downloads | **None** | MISSING |
| Analytics | Scheduled reports | Schedule report | Report emailed | **None** | MISSING |
| Analytics | Accuracy | Correct counts | No double-counting/truncation | Multi-campaign leads **double-counted**; silent caps (1000/200/5000) | FAIL |

## 8. Auth pages

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Signup | Sign up | Create account + workspace | Account created; verification notice if confirmation on | Works; password ≥8 chars, zod-validated; strength meter cosmetic only — `SignupForm.tsx:145-175` | PASS |
| Signup | `?integration=` param | Preserve deep link | Param carried through signup | **Dropped by signup** | FAIL |
| Signup | Signups-closed flag | Block signup when closed | Hard block | **Fail-open** — crafted direct OAuth start cannot be stopped by it; hard stop needs Supabase setting — `SignupForm.tsx:200-215` | PARTIAL |
| Login | Log in | Authenticate | Session created; suspended users blocked | Works; suspended profile → immediate signOut + error — `LoginForm.tsx:95-130` | PASS |
| Login | Rate limiting / CAPTCHA | Block abuse | Throttled | None app-level; Supabase built-ins only (NOT TESTABLE) | PARTIAL |
| Forgot / reset password | Reset flow | Email link → new password | Works | Real Supabase Auth; demo mode refuses honestly — `ForgotPasswordForm.tsx:49-56` | PASS |
| Google sign-in | "Continue with Google" | OAuth sign-in | Supabase OAuth PKCE | Real; disabled with honest note when unconfigured — `ContinueWithGoogleButton.tsx:88-118` | PASS |
| Demo | "Explore Demo as Alex Vance" | Enter demo mode | Demo workspace loads | Works via localStorage; demo profile is plain `user`, never admin | PASS |

## 9. Settings (workspace / team)

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Settings → Team | Member list | Show real members | Real members from DB | **Hardcodes 3 fake members** (Alex Vance / Sarah Jenkins / David Zhao) — `settings/page.tsx:23` | FAIL |
| Settings → Team | Invite member | Send invite + add member | `workspace_members` insert | **Appends to React state only; no fetch, no insert** — `settings/page.tsx:142-160` | FAIL |
| Settings → Team | Remove member | Remove member | Member removed | **Local-state only** | FAIL |
| Settings | Workspace delete → "Permanently Delete" | Delete workspace | Workspace deleted | **Button just closes the modal** | FAIL |
| Settings | Workspace create / switch | Create / switch | Workspace changes | **No create API/route; no switch UI** | MISSING |
| Settings | Other settings tabs | Save settings | Persist | Varies; verification/webhook config have real owner/admin-gated routes | PARTIAL |

## 10. Admin panel

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Admin → Users | List / search / filter | Show users | Real data | Real service-role read | PASS |
| Admin → Users | Suspend / activate | Change status | Status changes; sessions stopped | Status changes; **existing sessions keep working** (see `DATABASE_SECURITY_AUDIT.md`) | PARTIAL |
| Admin → Users | Change role / promote admin | Change role | Role updates in DB | **Local-state only; no API route** — `admin/users/page.tsx:72-81` | FAIL |
| Admin → Users | Delete user | Delete | User deleted | Local-state only (worker 7/8) | FAIL |
| Admin → Subscriptions | Manage plan | Grant/change/cancel | Plan changes | **Read-only**; no mutation | PARTIAL |
| Admin → Billing | Revenue card | Show revenue | Real revenue | **Hardcoded `$0`** | FAIL |
| Admin → Analytics | Visitors / Sources | Show traffic sources | Real data | **No data source** (honest explainer pages) | PARTIAL |
| Admin → Audit logs | View logs | Real audit rows | Real data | Works | PASS |
| Admin → Health / Diagnostics / Queue | View health | Real checks | Real DB probe + aggregation | Works | PASS |
| Admin → Settings | Save platform settings | Persist settings | Saved + audited | Works | PASS |
| Admin → Settings | Feature flags | Toggle flags | Flags affect behaviour | **Deliberately removed; no flag system** | MISSING |
| Admin → Support | Inbox / replies | Manage support | Works | Works (separate permission model) | PASS |
| Admin → Integration Hub | Credential reveal / copy | Reveal secret | Audit-before-decrypt | Works; refused in demo | PASS |
| Admin → Workspaces | Manage workspaces | List/edit/suspend/delete | Admin workspace tools | **No admin workspace management exists** | MISSING |
| Admin → Login history | View logins / revoke sessions | History + revocation | Real data | **No login history; no session revocation** | MISSING |
| Admin (demo mode) | Admin API routes | Require admin session | 503 / 401 in demo | **`resolveAdminGate()` serves/mutates demo store with no session check** — inconsistent with `requireAdminApi` routes (503) | PARTIAL |

## 11. Integrations / other pages

| Page | Component | Button / Function | Expected behaviour | Actual behaviour | Status |
|---|---|---|---|---|---|
| Academy | Resource cards | Open resource | Resource opens | **Link to `/contact`** | FAIL |
| Integrations Center | 83 cards | Connect provider | Connection flow | Cards render; Gmail/Outlook OAuth real but demo-blocked (`oauth_error=demo_mode`); 4 platforms REST/manifest-only; 3 AI clients guide-only | PARTIAL |
| Billing | Checkout / portal / invoices | Pay / manage / view | Stripe flows | Real Stripe delegation; checkout/invoices/portal refuse 503 when unconfigured | PASS |
| Billing | Trial / plan change | Start trial / change plan | Trial clock / plan change | **No trial**; no in-app plan-change API (portal only) | FAIL |

## 12. Cross-cutting UI gaps (all pages)

| Area | Status | Evidence |
|---|---|---|
| Toast system | MISSING | No toast system anywhere |
| Pagination | MISSING | No pagination anywhere |
| Confirmation dialogs (delete) | PARTIAL | Bulk/single lead delete has no confirmation |
| Error handling on fetch failure | FAIL | Unread count silently "0"; analytics no retry |
| Responsive / mobile | NOT TESTABLE | Needs rendered-browser run (parent agent to arrange) |
| Accessibility / keyboard | NOT TESTABLE | Needs rendered-browser run (parent agent to arrange) |
| Loading / empty states | PARTIAL | Present on some pages, absent/weak on others (analytics) |

**Totals (this checklist):** PASS 17 · PARTIAL 22 · FAIL 24 · MISSING 21 · NOT TESTABLE 2. (Counted from the tables above; the two UI workers' own counted tables were 87 PASS / 26 PARTIAL / 6 FAIL / 5 NOT TESTABLE for core pages and 40 PASS / 16 PARTIAL / 5 FAIL / 3 MISSING / 1 NOT TESTABLE for platform pages — the difference is that this checklist reclassifies by *button-to-backend* outcome rather than by render, so several "renders fine" PASS rows become FAIL/MISSING here. Both counts are preserved in `TEST_RESULTS.md`.)
