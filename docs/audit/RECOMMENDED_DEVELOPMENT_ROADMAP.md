# NxtSend — Recommended Development Roadmap

**Audited commit:** `3a39839` — 2026-12-02.
**Ordering principle:** fix what misleads customers and leaks money first (P0), then decide LinkedIn's direction before building anything LinkedIn-shaped (P1), then complete the SaaS fundamentals (P2), then integrations/advanced automation (P3), then AI differentiators (P4), then performance/scale/polish (P5). No P1 LinkedIn build should start until the direction decision in `LINKEDIN_AUTOMATION_GAP_ANALYSIS.md` §7 is taken and recorded.

## P0 — Critical bugs / security (do first; blocks any paying customer)

| # | Item | Evidence | Notes |
|---|---|---|---|
| P0-1 | Fix `workspaces.plan` self-upgrade bypass | `001:293-297`; `entitlement.ts:130-150` | Add `WITH CHECK (plan = OLD.plan)` / column-level grant, or drop the `workspaces.plan` fallback. Migration + verify live. |
| P0-2 | Enforce suspension for live sessions | `middleware.ts`; `helpers.ts:44-90` | Check `profiles.status` in middleware/`getCurrentUser()` and/or a `status`-aware RLS policy. |
| P0-3 | Enforce plan limits at create/import (leads/campaigns/accounts) | `credit-rules/page.tsx:106-112` | Call `checkLimit` in every create/import path; hard-block, not just flag. |
| P0-4 | Stop silently consuming skipped LinkedIn steps | `executor/core.ts:384-396, 596-610` | Record as `blocked` (not `skipped`), do not advance the enrollment, do not consume warm-up/safety budgets. Ship regardless of the LinkedIn direction decision. |
| P0-5 | Correct marketing claims (homepage + pricing) | Live pages fetched 2026-12-02 | Remove or clearly label: 14-day trial, per-seat pricing, LinkedIn features, A/B testing, white-label, rented profiles — until each is real. |
| P0-6 | Implement the 14-day trial or remove the claim | No `trial_period_days` anywhere | Either pass `trial_period_days` to Stripe + trial clock/expiry enforcement, or remove "Free for 14 days" everywhere. |
| P0-7 | Reconcile pricing models | `plans.ts:1-17`; `pricing/page.tsx:20,26` | One model: per-seat ($49/seat, $499/20, $387) or flat ($49/$149/$299) — in marketing, billing code, and Stripe prices. |
| P0-8 | SSRF-safe webhook fetching + encrypt webhook secrets | `DATABASE_SECURITY_AUDIT.md` §5 | SSRF-safe fetch (resolve + allowlist, follow-redirect guards); encrypt stored secrets with TOKEN_ENCRYPTION_KEY. |
| P0-9 | Apply + verify migrations live (esp. 002, 021) | 002 header; `021_audit_logs_admin_only_select.sql` | Apply via Supabase SQL Editor; verify policies exist live; the audit-log leak is live until 021 is applied. |
| P0-10 | Add CI + minimal test suite + run `npm audit` | No CI; `npm audit` BLOCKED (proxy 403) | CI with build + tests; `npm audit` with registry access; fix critical vulns. |
| P0-11 | Real team/workspace backend (invite/remove/create/switch) | `settings/page.tsx:23, 142-160` | Replace hardcoded fake members + local-state-only actions with real API + `workspace_members` writes. Blocks any "team" sale. |

## P1 — Core LinkedIn automation (after the direction decision)

| # | Item | Evidence / feasibility |
|---|---|---|
| P1-1 | **Take the LinkedIn direction decision** (compliant-only vs email-live-first vs accept ToS/ban risk) | Open; no user choice recorded. Legal review required for (c). No build starts before this. |
| P1-2 | Implement `w_member_social` engagement (like/comment/react/post) | The **only** officially supported LinkedIn automation; feasible with member OAuth. Market as "engagement", never "outreach". |
| P1-3 | Runtime sequence condition evaluation | Executor must evaluate branches, stop-on-reply, stop-on-acceptance — currently UI-only. Feasible; needs executor + tests. |
| P1-4 | Sender rotation | Gated on a LinkedIn send path existing; design per-account rotation + caps now, build after P1-1. |
| P1-5 | AI reply classification + interested-lead detection | Feasible (LLM classify inbox replies; add "interested" metric — currently nonexistent). P1 because it defines the product's value metric. |
| P1-6 | A/B testing | Sold on all plans; build variant split + winner selection. Feasible; needs analytics plumbing. |
| P1-7 | Real team collaboration (roles incl. Manager/Viewer, permissions) | Only owner/admin/member exist; any member can delete everything. Extend role model + per-module RLS/app checks. |
| P1-8 | Multi-workspace (create/switch, deterministic resolution) | Replace `limit(1)` arbitrary resolution; add switcher + create flow. |
| P1-9 | AI personalisation at send time | Feasible (LLM rewrite with variables + fallbacks); needs missing-variable validation first (P0-adjacent: `{{frist_name}}` ships literally). |
| P1-10 | Lead edit/detail, merge, notes/activity/history | Create/list/delete only today. Standard CRUD + timeline work. |
| P1-11 | Inbox realtime + draft persistence + assignment/labels/archive | Realtime subscriptions (or polling) + single source of truth (fix demo split-brain); persist drafts; implement assignment/labels APIs. |
| P1-12 | CSRF + CSP + server-side validation (zod in API routes) | Straightforward hardening; zod in 0/318 routes today. |
| P1-13 | Configure + test Gmail/Outlook OAuth live | Code real, demo-blocked, unconfigured. Needs owner-side OAuth client setup. |
| P1-14 | Fix analytics accuracy (double-counting, silent caps, `accepted` null) | Correct counting; surface completion/failed/pending; remove unverified "2.8x" tip. |

## P2 — Essential SaaS

| # | Item | Notes |
|---|---|---|
| P2-1 | Admin role change API + admin workspace/plan management | Role change is local-state-only; no admin workspace or plan tools. |
| P2-2 | Login history + session revocation | No table/page/API; Supabase `auth.admin` never used. |
| P2-3 | Trial expiry + grace-period UX (once trial exists) | Follows P0-6. |
| P2-4 | Publish flow + version history for sequences | `replaceCampaignSteps` destructive + non-transactional today; add versioning + transactions. |
| P2-5 | Drag-drop step reorder | Missing in builder. |
| P2-6 | Server-side pagination + sorting everywhere | Leads, inbox, analytics — none exists. |
| P2-7 | Analytics filters + export (CSV/Excel/PDF) + scheduled reports | None exist. |
| P2-8 | Saved filters / smart lists; bulk edit/tag/assign; custom-fields UI | Lead-management gaps. |
| P2-9 | Working-hours timezones + timezone-aware sending | UTC-only today; needs workspace timezone. |
| P2-10 | Toast system + confirmation dialogs + error states | No toasts; bulk delete has no confirmation; unread-count failure silently "0"; analytics has no retry. |
| P2-11 | Fix dead global search (wire it or remove it) | Dead on every page. |
| P2-12 | Campaign detail Delete/Duplicate + live run/status | Missing on detail page. |
| P2-13 | Lead Finder "Add to campaign" must enrol (or be relabelled) | Currently only tags. |
| P2-14 | SDKs + API-key scope beyond n8n | Developer surface is the strongest differentiator; no SDK exists. |
| P2-15 | Correct adapter-count claim (60, not 64) + Muse registry text ("18 tools" → 54) | User-visible claims. |
| P2-16 | Reconcile Weezly classification (`not_implemented` vs BLOCKED) | Implement or remove. |
| P2-17 | White-label (Agency tier) — build or stop selling | Currently a marketing mockup only. |
| P2-18 | App-level login rate limiting / CAPTCHA | Depends on Supabase built-ins only (NOT TESTABLE). |

## P3 — Integrations / advanced automation

| # | Item | Notes |
|---|---|---|
| P3-1 | CRM sync depth (bi-directional, field mapping, dedupe-on-sync) | Unproven per provider; listed as a gap vs competitors. |
| P3-2 | Webhook delivery retries (wire the dead `webhook_retry` handler or remove it) | Handler never enqueued. |
| P3-3 | Category J provider guides | 63 guides; none for Category J. |
| P3-4 | Message-draft endpoint; campaign launch via API (not dashboard-only) | Missing / partial. |
| P3-5 | Persistent idempotency ledger (beyond billing) | None outside `billing_events`. |
| P3-6 | Enrichment automation (triggered enrichment on lead add) | Feasible via existing enrichment providers once live-verified. |
| P3-7 | Shared templates + template cloning | Partially present for email; extend + add cloning. |
| P3-8 | Visual workflow builder | Competitor-parity item (HeyReach/Aimfox/Closely/Flow AI comparison); larger build — design after P1 conditions land. |
| P3-9 | Webhook subscription management UI + secret rotation | Follows P0-8 encryption. |

## P4 — AI / competitive differentiators

| # | Item | Notes |
|---|---|---|
| P4-1 | Smart follow-ups (AI-timed, reply-aware) | Builds on P1-5 classification. |
| P4-2 | Lead scoring | New; needs scoring model + data. |
| P4-3 | AI assistant (sequence drafting, reply drafting) | Builds on P1-9 personalisation. |
| P4-4 | Advanced analytics (cohorts, deliverability, per-account health dashboard) | Account health dashboard is a competitor-parity item; deliverability views partially exist in admin. |
| P4-5 | Usage monitoring + audit-log surfacing for workspaces | Admin has usage/audit; workspace-level views are thinner. |
| P4-6 | Advanced permissions (per-module grants) | Builds on P1-7 roles. |

## P5 — Performance / scalability / polish

| # | Item | Notes |
|---|---|---|
| P5-1 | Real queue (atomic claiming, `maxDuration`, retries, concurrency) | Replaces 25-jobs/tick sequential cron. |
| P5-2 | Database transactions for multi-write ops (esp. step replacement) | Zero transactions today. |
| P5-3 | Batched executor queries (fix N+1: ~6 queries × 200 enrollments) | Batch + index review. |
| P5-4 | Shared cache (Redis) + shared rate limiting | In-memory per-instance limits are ineffective on Vercel. |
| P5-5 | Realtime subscriptions (inbox) | Or polling with a single source of truth. |
| P5-6 | More frequent scheduling (replace single daily 06:00 cron) | Scheduled replies up to ~24h late today. |
| P5-7 | Monitoring / alerting / SLOs | None today. |
| P5-8 | Fail-closed safety reads (remove `.catch(()=>null)` on safety paths) | A failing safety check currently reads as "safe". |
| P5-9 | Remove dead code (`usage_rollup`, `webhook_retry` if unwired) | Or wire them. |
| P5-10 | Unbounded-read limits on every list endpoint | `listLeads`, inbox messages, `listDue` unbounded. |
| P5-11 | Responsive / mobile / accessibility / keyboard audit (rendered browser) | NOT TESTABLE in this audit — needs a browser-task run. |
| P5-12 | Academy resources (real content, not `/contact` links); `?integration=` param preservation; admin revenue card wiring; Visitors/Sources data | Small polish items from the UI checklist. |

## Sequencing summary

```
P0 (now)      Security/billing fixes · stop silent LinkedIn skips · fix marketing · CI/tests
        ↓
P1 (decide)   LinkedIn direction decision → w_member_social only · conditions · AI classification
              · A/B · teams/roles · multi-workspace · inbox realtime · live email OAuth
        ↓
P2 (SaaS)     Admin tools · publish/versioning · pagination · analytics export · SDKs · white-label
        ↓
P3 (integr.)  CRM sync depth · webhook retries · guides · workflow builder design
        ↓
P4 (AI)       Smart follow-ups · lead scoring · AI assistant · advanced analytics
        ↓
P5 (scale)    Real queue · transactions · cache · Realtime · monitoring · a11y audit
```

**Re-audit trigger:** after P0 is complete, re-run this audit set against the new HEAD — particularly the production-readiness checklist (§7 gates) — before taking any paying customer.
